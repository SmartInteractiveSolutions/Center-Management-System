/**
 * A small client for the Hypersender WhatsApp API (docs.hypersender.com, v2). It takes an
 * injected `fetch`, so tests never reach the network. Errors it returns are short and never
 * contain the token.
 */

import type { CampaignPart } from "@/lib/campaigns/parts";

export const HYPERSENDER_BASE = "https://app.hypersender.com/api/whatsapp/v2";

const DEFAULT_TIMEOUT_MS = 15_000;
const MAX_ERROR = 200;

/**
 * A send's outcome. `retry`: it surely didn't go (a 429, or a connection that never opened), so
 * it may be sent again. `unsure`: no clear answer came back (a timeout, a lost connection, a
 * 5xx), so the message may have gone and must never be sent again. `auth`: a 401/403, the
 * instance or its token no longer works, so the worker pauses the branch's campaigns instead of
 * failing the recipient.
 */
export type SendResult =
  | { ok: true; queuedUuid: string }
  | { ok: false; retry: boolean; error: string; auth?: true; unsure?: true };

/**
 * What a look at the connection finds: it works (`ok`), the token is refused (`auth`, 401/403),
 * Hypersender is down or limiting us (`down`), or it answers with another error (`refused`).
 */
export type ConnectionState = "ok" | "auth" | "down" | "refused";

/**
 * A queued request's outcome. `retry` covers a lookup that failed itself (a network error, or
 * any refusal: a 404 means it isn't found yet, or no longer) and a request Hypersender answered
 * with a 5xx, which it usually tries again itself (`error` says why); `limited` a 429 on the
 * lookup: no more for now; `auth` a 401/403 on the lookup.
 */
export type QueuedResult =
  | { state: "processing" }
  | { state: "sent" }
  | { state: "failed"; error: string }
  | { state: "retry"; error?: string }
  | { state: "limited" }
  | { state: "auth" };

const isAuthStatus = (status: number) => status === 401 || status === 403;

export type MediaKind = "image" | "video" | "file";

export type Hypersender = {
  sendText(chatId: string, text: string): Promise<SendResult>;
  sendMedia(
    kind: MediaKind,
    chatId: string,
    media: { url: string; mimetype: string; fileName: string },
    /** Left out for an attachment sent after the first: it then goes without a caption. */
    caption?: string,
  ): Promise<SendResult>;
  queuedResult(uuid: string): Promise<QueuedResult>;
  /** Looks whether the instance and token work; sends nothing. */
  checkConnection(): Promise<ConnectionState>;
};

export type HypersenderOptions = {
  instanceId: string;
  token: string;
  fetch?: typeof fetch;
  timeoutMs?: number;
};

/**
 * The WhatsApp chat of a campaign number: an Egyptian mobile `01012345678` → `201012345678@c.us`;
 * a number from abroad in E.164 `+966501234567` → `966501234567@c.us` (never `+20`).
 */
export function chatIdFor(mobile: string): string {
  if (/^01[0125]\d{8}$/.test(mobile)) return `20${mobile.slice(1)}@c.us`;
  if (/^\+[1-9]\d{6,14}$/.test(mobile) && !mobile.startsWith("+20")) return `${mobile.slice(1)}@c.us`;
  throw new Error("chatIdFor: not 01XXXXXXXXX or a +E.164 number from outside Egypt");
}

/** Sends one part of a campaign message: the text, or an attachment (with its caption, if any). */
export function sendPart(client: Hypersender, chatId: string, part: CampaignPart): Promise<SendResult> {
  return part.kind === "text"
    ? client.sendText(chatId, part.text)
    : client.sendMedia(part.kind, chatId, part.media, part.caption);
}

/** A reply's status and parsed body; `body` is undefined when it couldn't be read. */
type Reply = { status: number; body: unknown };

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/** Socket errors that mean the connection never opened, whatever the system call. */
const NEVER_OPENED = new Set(["ENOTFOUND", "EAI_AGAIN", "ECONNREFUSED", "UND_ERR_CONNECT_TIMEOUT"]);

/**
 * Whether `fetch` failed before anything could be sent: the host wasn't found, or no connection
 * to it opened. Anything else (or anything unknown) may have reached Hypersender.
 */
function neverSent(err: unknown): boolean {
  const cause = err instanceof Error ? err.cause : undefined;
  const opened = (e: unknown): boolean => {
    if (e instanceof AggregateError) return e.errors.length === 0 || e.errors.some(opened);
    if (!isRecord(e)) return true;
    return !(NEVER_OPENED.has(String(e.code)) || e.syscall === "connect" || e.syscall === "getaddrinfo");
  };
  return !opened(cause);
}

export function createHypersender(opts: HypersenderOptions): Hypersender {
  const doFetch = opts.fetch ?? fetch;
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const base = `${HYPERSENDER_BASE}/${encodeURIComponent(opts.instanceId)}`;

  /** Short, single-line, without the token. */
  const clean = (text: string): string => {
    let s = text.replace(/\s+/g, " ").trim();
    if (opts.token) s = s.split(opts.token).join("[hidden]");
    return s.length > MAX_ERROR ? s.slice(0, MAX_ERROR) : s;
  };

  /** The `message` of a JSON error body (or the text itself), or `fallback`. */
  const messageOf = (body: unknown, fallback: string): string => {
    if (typeof body === "string") {
      const trimmed = body.trim();
      if (trimmed.startsWith("{")) {
        try {
          return messageOf(JSON.parse(trimmed), fallback);
        } catch {
          // not JSON: use the text itself
        }
      }
      return clean(trimmed || fallback);
    }
    if (isRecord(body) && typeof body.message === "string" && body.message.trim()) return clean(body.message);
    return clean(fallback);
  };

  /**
   * One request; throws only when no status came back (a network error, or the timeout before
   * the reply). Once there is a status it is returned: a body that can't be read (a broken
   * stream, or the timeout while reading it) comes back as `undefined`, so a 2xx send is never
   * taken for a lost answer.
   */
  async function request(method: "GET" | "POST", path: string, payload?: unknown): Promise<Reply> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await doFetch(`${base}${path}`, {
        method,
        headers: {
          Authorization: `Bearer ${opts.token}`,
          Accept: "application/json",
          "Content-Type": "application/json",
          // Each request gets its own connection: a send on a reused one the server had just
          // closed loses its answer, and a lost answer costs the number.
          Connection: "close",
        },
        body: payload === undefined ? undefined : JSON.stringify(payload),
        signal: controller.signal,
      });
      let text: string;
      try {
        text = await res.text();
      } catch {
        return { status: res.status, body: undefined };
      }
      let body: unknown = text;
      if (text) {
        try {
          body = JSON.parse(text);
        } catch {
          // keep the text
        }
      }
      return { status: res.status, body };
    } finally {
      clearTimeout(timer);
    }
  }

  async function send(path: string, payload: Record<string, unknown>): Promise<SendResult> {
    let reply: Reply;
    try {
      reply = await request("POST", path, payload);
    } catch (err) {
      if (neverSent(err)) return { ok: false, retry: true, error: "network error" };
      const timedOut = err instanceof Error && err.name === "AbortError";
      return { ok: false, retry: false, unsure: true, error: timedOut ? "timeout" : "connection lost" };
    }
    const { status, body } = reply;
    if (status >= 200 && status < 300) {
      const uuid = isRecord(body) ? body.queued_request_uuid : undefined;
      if (typeof uuid === "string" && uuid) return { ok: true, queuedUuid: uuid };
      // Accepted but with no id to follow: it may have gone out.
      return { ok: false, retry: false, unsure: true, error: "no queued request id in the reply" };
    }
    if (isAuthStatus(status)) return { ok: false, retry: false, auth: true, error: messageOf(body, `HTTP ${status}`) };
    // A 5xx can come after the message was taken (a gateway that gave up waiting).
    if (status >= 500) return { ok: false, retry: false, unsure: true, error: `HTTP ${status}` };
    return { ok: false, retry: status === 429, error: messageOf(body, `HTTP ${status}`) };
  }

  return {
    sendText(chatId, text) {
      return send("/send-text-safe", { chatId, text });
    },

    sendMedia(kind, chatId, media, caption) {
      const payload: Record<string, unknown> = {
        chatId,
        url: media.url,
        mimetype: media.mimetype,
        fileName: media.fileName,
      };
      if (caption !== undefined) payload.caption = caption;
      return send(`/send-${kind}`, payload);
    },

    async queuedResult(uuid) {
      let reply: Reply;
      try {
        reply = await request("GET", `/queued-requests/${encodeURIComponent(uuid)}`);
      } catch {
        return { state: "retry" };
      }
      const { status, body } = reply;
      if (isAuthStatus(status)) return { state: "auth" };
      if (status === 429) return { state: "limited" };
      // The lookup itself didn't work (404: not found yet). That says nothing of the message.
      if (status < 200 || status >= 300) return { state: "retry" };
      const record = isRecord(body) && isRecord(body.data) && !("response_status" in body) ? body.data : body;
      const raw = isRecord(record) ? record.response_status : undefined;
      if (raw === null || raw === undefined || raw === "") return { state: "processing" };
      const code = Number(raw);
      if (!Number.isFinite(code)) return { state: "retry" };
      if (code >= 200 && code < 300) return { state: "sent" };
      const error = messageOf(isRecord(record) ? record.response_body : undefined, `HTTP ${code}`);
      return { state: code >= 400 && code < 500 ? "failed" : "retry", error };
    },

    async checkConnection() {
      try {
        const { status } = await request("GET", "/contacts/get-all?per_page=1");
        if (status >= 200 && status < 300) return "ok";
        if (isAuthStatus(status)) return "auth";
        return status === 429 || status >= 500 ? "down" : "refused";
      } catch {
        return "down";
      }
    },
  };
}
