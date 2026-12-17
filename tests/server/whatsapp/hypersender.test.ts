import { describe, expect, it } from "vitest";
import { chatIdFor, createHypersender, HYPERSENDER_BASE } from "@/server/whatsapp/hypersender";

const INSTANCE = "9f1c2b3a-4d5e-4f60-8a7b-1c2d3e4f5a6b";
const TOKEN = "fake-token-only-for-tests";

type Call = { url: string; init: RequestInit };

/** A fake `fetch` answering each call with the next reply (or throwing it); never the network. */
function fakeFetch(...replies: (Response | Error)[]) {
  const calls: Call[] = [];
  const fn = (async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ url: String(input), init: init ?? {} });
    const next = replies.shift();
    if (!next) throw new Error("fakeFetch: no reply left");
    if (next instanceof Error) throw next;
    return next;
  }) as typeof fetch;
  return { fn, calls };
}

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

const client = (f: typeof fetch, timeoutMs?: number) =>
  createHypersender({ instanceId: INSTANCE, token: TOKEN, fetch: f, timeoutMs });

const CHAT = "201012345678@c.us";

describe("hypersender client", () => {
  it("sendText posts { chatId, text } to send-text-safe with the bearer header and returns the queued uuid", async () => {
    const { fn, calls } = fakeFetch(json(201, { queued: true, queued_request_uuid: "q-1" }));
    const res = await client(fn).sendText(CHAT, "أهلا يا أحمد");
    expect(res).toEqual({ ok: true, queuedUuid: "q-1" });
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe(`${HYPERSENDER_BASE}/${INSTANCE}/send-text-safe`);
    expect(calls[0].url).toBe(`https://app.hypersender.com/api/whatsapp/v2/${INSTANCE}/send-text-safe`);
    expect(calls[0].init.method).toBe("POST");
    const headers = calls[0].init.headers as Record<string, string>;
    expect(headers.Authorization).toBe(`Bearer ${TOKEN}`);
    expect(headers.Accept).toBe("application/json");
    expect(headers["Content-Type"]).toBe("application/json");
    // Its own connection: a reused one the server had closed would lose the answer.
    expect(headers.Connection).toBe("close");
    expect(JSON.parse(String(calls[0].init.body))).toEqual({ chatId: CHAT, text: "أهلا يا أحمد" });
  });

  it("a 429 is a retry; a 5xx is unsure (it may have gone out), never a retry", async () => {
    const { fn } = fakeFetch(
      json(429, { message: "Too Many Attempts." }),
      json(500, { message: "Server Error" }),
      json(503, { message: "down" }),
      new Response("<html>bad gateway</html>", { status: 502 }),
      json(504, {}),
    );
    const c = client(fn);
    expect(await c.sendText(CHAT, "x")).toEqual({ ok: false, retry: true, error: "Too Many Attempts." });
    // Only the status: a gateway's own page says nothing useful to a person.
    for (const status of [500, 503, 502, 504]) {
      expect(await c.sendText(CHAT, "x")).toEqual({ ok: false, retry: false, unsure: true, error: `HTTP ${status}` });
    }
  });

  it("a 422 is a failure with the body's message", async () => {
    const message = "The number you want to send the message to is not on whatsapp.";
    const { fn } = fakeFetch(json(422, { message }));
    expect(await client(fn).sendText(CHAT, "x")).toEqual({ ok: false, retry: false, error: message });
  });

  it("a 401 or 403 on a send is not a retry and is marked auth; other 4xx carry no auth mark", async () => {
    const { fn } = fakeFetch(
      json(401, { message: "Unauthenticated." }),
      json(403, { message: "Forbidden." }),
      json(404, { message: "Not found." }),
    );
    const c = client(fn);
    expect(await c.sendText(CHAT, "x")).toEqual({ ok: false, retry: false, auth: true, error: "Unauthenticated." });
    expect(await c.sendMedia("image", CHAT, { url: "https://b/i.png", mimetype: "image/png", fileName: "i.png" }, "")).toEqual(
      { ok: false, retry: false, auth: true, error: "Forbidden." },
    );
    const notFound = await c.sendText(CHAT, "x");
    expect(notFound).toEqual({ ok: false, retry: false, error: "Not found." });
    expect("auth" in notFound).toBe(false);
  });

  it("keeps error text to 200 characters and never echoes the token", async () => {
    const { fn } = fakeFetch(json(400, { message: `bad token ${TOKEN} ${"x".repeat(300)}` }));
    const res = await client(fn).sendText(CHAT, "x");
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.retry).toBe(false);
    expect(res.error.length).toBeLessThanOrEqual(200);
    expect(res.error).not.toContain(TOKEN);
    expect(res.error.startsWith("bad token")).toBe(true);
  });

  /** What Node's fetch throws: a TypeError with the socket's error as its cause. */
  const fetchFailed = (cause?: unknown) => new TypeError("fetch failed", { cause });
  const coded = (code: string, syscall?: string) => Object.assign(new Error(code), { code, syscall });

  it("a connection that never opened is a retry: nothing was sent", async () => {
    const neverOpened = [
      coded("ENOTFOUND", "getaddrinfo"),
      coded("EAI_AGAIN", "getaddrinfo"),
      coded("ECONNREFUSED", "connect"),
      coded("ETIMEDOUT", "connect"),
      coded("ECONNRESET", "connect"),
      coded("UND_ERR_CONNECT_TIMEOUT"),
      // Several addresses tried, none opened.
      Object.assign(new AggregateError([coded("ECONNREFUSED", "connect"), coded("ETIMEDOUT", "connect")]), {
        code: "ECONNREFUSED",
      }),
    ];
    const { fn } = fakeFetch(...neverOpened.map(fetchFailed));
    const c = client(fn);
    for (const e of neverOpened) {
      expect(await c.sendText(CHAT, "x"), String(e)).toEqual({ ok: false, retry: true, error: "network error" });
    }
  });

  it("a connection lost after the request may have left, or a timeout, is unsure, never a retry", async () => {
    const lost = [
      coded("UND_ERR_SOCKET"),
      coded("ECONNRESET", "read"),
      coded("EPIPE", "write"),
      coded("ETIMEDOUT", "read"),
      Object.assign(new AggregateError([coded("ECONNREFUSED", "connect"), coded("ECONNRESET", "read")]), {
        code: "ECONNREFUSED",
      }),
      new AggregateError([]),
      undefined,
    ];
    const { fn } = fakeFetch(...lost.map(fetchFailed), new Error("no idea"));
    const c = client(fn);
    for (let i = 0; i <= lost.length; i++) {
      expect(await c.sendText(CHAT, "x"), String(i)).toEqual({
        ok: false,
        retry: false,
        unsure: true,
        error: "connection lost",
      });
    }

    // A fetch that only ends when aborted.
    const hanging = ((_: RequestInfo | URL, init?: RequestInit) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
      })) as typeof fetch;
    expect(await client(hanging, 20).sendText(CHAT, "x")).toEqual({
      ok: false,
      retry: false,
      unsure: true,
      error: "timeout",
    });
  });

  it("a 2xx with no queued uuid is unsure (it may have gone out)", async () => {
    const { fn } = fakeFetch(json(201, { queued: true }));
    expect(await client(fn).sendText(CHAT, "x")).toMatchObject({ ok: false, retry: false, unsure: true });
  });

  it("a 201 whose body can't be read is never a retry (no double send)", async () => {
    const broken = new Response(
      new ReadableStream({
        start(controller) {
          controller.error(new Error("stream broke"));
        },
      }),
      { status: 201 },
    );
    const { fn } = fakeFetch(broken);
    expect(await client(fn).sendText(CHAT, "x")).toEqual({
      ok: false,
      retry: false,
      unsure: true,
      error: "no queued request id in the reply",
    });

    // The status arrives, then the timeout aborts while the body is still streaming.
    const slowBody = ((_: RequestInfo | URL, init?: RequestInit) =>
      Promise.resolve(
        new Response(
          new ReadableStream({
            start(controller) {
              init?.signal?.addEventListener("abort", () =>
                controller.error(new DOMException("aborted", "AbortError")),
              );
            },
          }),
          { status: 201 },
        ),
      )) as typeof fetch;
    expect(await client(slowBody, 20).sendText(CHAT, "x")).toEqual({
      ok: false,
      retry: false,
      unsure: true,
      error: "no queued request id in the reply",
    });
  });

  it("sendMedia('video') posts url, mimetype, fileName and caption to send-video", async () => {
    const { fn, calls } = fakeFetch(json(201, { queued: true, queued_request_uuid: "q-2" }));
    const media = { url: "https://blob.example/v.mp4", mimetype: "video/mp4", fileName: "v.mp4" };
    expect(await client(fn).sendMedia("video", CHAT, media, "شوف الفيديو")).toEqual({ ok: true, queuedUuid: "q-2" });
    expect(calls[0].url).toBe(`${HYPERSENDER_BASE}/${INSTANCE}/send-video`);
    expect(JSON.parse(String(calls[0].init.body))).toEqual({
      chatId: CHAT,
      url: media.url,
      mimetype: media.mimetype,
      fileName: media.fileName,
      caption: "شوف الفيديو",
    });
  });

  it("sendMedia without a caption leaves the caption out", async () => {
    const { fn, calls } = fakeFetch(json(201, { queued: true, queued_request_uuid: "q-3" }));
    const media = { url: "https://blob.example/f.pdf", mimetype: "application/pdf", fileName: "f.pdf" };
    await client(fn).sendMedia("file", CHAT, media);
    expect(JSON.parse(String(calls[0].init.body))).toEqual({ chatId: CHAT, ...media });
  });

  it("sendMedia('image') and sendMedia('file') post to send-image and send-file", async () => {
    const { fn, calls } = fakeFetch(
      json(201, { queued: true, queued_request_uuid: "a" }),
      json(201, { queued: true, queued_request_uuid: "b" }),
    );
    const c = client(fn);
    await c.sendMedia("image", CHAT, { url: "https://b/i.png", mimetype: "image/png", fileName: "i.png" }, "");
    await c.sendMedia("file", CHAT, { url: "https://b/f.pdf", mimetype: "application/pdf", fileName: "f.pdf" }, "");
    expect(calls.map((c) => c.url)).toEqual([
      `${HYPERSENDER_BASE}/${INSTANCE}/send-image`,
      `${HYPERSENDER_BASE}/${INSTANCE}/send-file`,
    ]);
  });

  it("queuedResult maps response_status null / 200 / 422 / 500 to processing / sent / failed / retry with its reason", async () => {
    const { fn, calls } = fakeFetch(
      json(200, { uuid: "q-1", response_status: null, response_body: null }),
      json(200, { uuid: "q-1", response_status: 200, response_body: { id: "m" } }),
      json(200, { uuid: "q-1", response_status: 422, response_body: { message: "Not on WhatsApp." } }),
      json(200, { uuid: "q-1", response_status: 500, response_body: { message: "oops" } }),
    );
    const c = client(fn);
    expect(await c.queuedResult("q-1")).toEqual({ state: "processing" });
    expect(await c.queuedResult("q-1")).toEqual({ state: "sent" });
    expect(await c.queuedResult("q-1")).toEqual({ state: "failed", error: "Not on WhatsApp." });
    expect(await c.queuedResult("q-1")).toEqual({ state: "retry", error: "oops" });
    expect(calls[0].url).toBe(`${HYPERSENDER_BASE}/${INSTANCE}/queued-requests/q-1`);
    expect(calls[0].init.method).toBe("GET");
    expect((calls[0].init.headers as Record<string, string>).Authorization).toBe(`Bearer ${TOKEN}`);
    // Not kept open either: the next send would reuse it.
    expect((calls[0].init.headers as Record<string, string>).Connection).toBe("close");
  });

  it("queuedResult keeps a failed response_body message to 200 characters, and retries when the lookup itself fails", async () => {
    const { fn } = fakeFetch(
      json(200, { response_status: 400, response_body: JSON.stringify({ message: "y".repeat(500) }) }),
      json(503, {}),
      new TypeError("fetch failed"),
    );
    const c = client(fn);
    const failed = await c.queuedResult("q");
    expect(failed.state).toBe("failed");
    if (failed.state === "failed") expect(failed.error).toBe("y".repeat(200));
    expect(await c.queuedResult("q")).toEqual({ state: "retry" });
    expect(await c.queuedResult("q")).toEqual({ state: "retry" });
  });

  it("queuedResult: a 401 / 403 lookup is auth, any other refused lookup is a retry: it says nothing of the message", async () => {
    const { fn } = fakeFetch(
      json(401, { message: "Unauthenticated." }),
      json(403, {}),
      json(404, { message: "Not found." }),
      json(400, { message: "Bad uuid." }),
    );
    const c = client(fn);
    expect(await c.queuedResult("q")).toEqual({ state: "auth" });
    expect(await c.queuedResult("q")).toEqual({ state: "auth" });
    expect(await c.queuedResult("q")).toEqual({ state: "retry" });
    expect(await c.queuedResult("q")).toEqual({ state: "retry" });
  });

  it("queuedResult: a 429 lookup is limited, so the caller stops asking", async () => {
    const { fn } = fakeFetch(json(429, { message: "Too Many Attempts." }));
    expect(await client(fn).queuedResult("q")).toEqual({ state: "limited" });
  });

  it("checkConnection GETs contacts/get-all?per_page=1: ok on 2xx, auth on 401 / 403, down on 429 / 5xx or no answer, else refused", async () => {
    const { fn, calls } = fakeFetch(
      json(200, { data: [] }),
      json(401, { message: "Unauthenticated." }),
      json(403, {}),
      json(404, {}),
      json(429, {}),
      json(503, {}),
      new TypeError("fetch failed"),
    );
    const c = client(fn);
    for (const state of ["ok", "auth", "auth", "refused", "down", "down", "down"]) {
      expect(await c.checkConnection()).toBe(state);
    }
    expect(calls[0].url).toBe(`${HYPERSENDER_BASE}/${INSTANCE}/contacts/get-all?per_page=1`);
    expect(calls[0].init.method).toBe("GET");
    expect((calls[0].init.headers as Record<string, string>).Authorization).toBe(`Bearer ${TOKEN}`);
  });

  it("chatIdFor turns an Egyptian mobile into a WhatsApp chat id", () => {
    expect(chatIdFor("01012345678")).toBe("201012345678@c.us");
    expect(chatIdFor("01512345678")).toBe("201512345678@c.us");
    expect(() => chatIdFor("0225551234")).toThrow();
    expect(() => chatIdFor("+201012345678")).toThrow();
  });

  it("chatIdFor turns an international +E.164 number into its chat id, and refuses anything else", () => {
    expect(chatIdFor("+966501234567")).toBe("966501234567@c.us");
    expect(chatIdFor("+971501234567")).toBe("971501234567@c.us");
    for (const bad of ["966501234567", "+0966501234567", "+1234", "+9665012345678901", "+96650-123", "", "01012345678 "]) {
      expect(() => chatIdFor(bad), bad).toThrow();
    }
  });
});
