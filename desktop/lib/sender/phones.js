"use strict";

/** Looking a number up, handing a message over (uploading its file too), and WhatsApp's answer to it. */
const LOOKUP_MS = 30_000;
const SEND_MS = 4 * 60 * 1000;
const ANSWER_MS = 30_000;
const RECONNECT_MS = [2_000, 5_000, 15_000, 30_000, 60_000];
/** WhatsApp keeps an uploaded file for longer than this; after it, it is uploaded again. */
const UPLOAD_KEEP_MS = 12 * 60 * 60 * 1000;

const realTimers = {
  set: (fn, ms) => setTimeout(fn, ms),
  clear: (t) => clearTimeout(t),
  now: () => Date.now(),
};

const silent = {
  level: "silent",
  child: () => silent,
  trace() {},
  debug() {},
  info() {},
  warn() {},
  error() {},
  fatal() {},
};

/** `01012345678` → `201012345678`; a number with its country code only loses the `+`. */
const toDigits = (mobile) => (/^01\d{9}$/.test(mobile) ? `2${mobile}` : mobile.replace(/\D/g, ""));

/** The number of a WhatsApp id: `201012345678:7@s.whatsapp.net` → `201012345678`. */
const numberOf = (jid) => /^(\d+)[:@]/.exec(jid ?? "")?.[1] ?? null;

/**
 * The linked phones, each its own WhatsApp connection. The server says which there should be
 * (`apply`); this keeps them connected, says how each is (`report`) and sends one message at a
 * time from each (`send`). Incoming messages are never read, kept or passed on.
 */
function createPhones({ baileys, logins, media, thumbnail = async () => null, onChange = () => {}, timers = realTimers }) {
  const { Browsers, DisconnectReason, NACK_REASONS, generateMessageIDV2, makeCacheableSignalKeyStore, makeWASocket } = baileys;
  /** id -> { id, link, state, mobile, qr, login, conn, failures, timer, waiting, checked, uploads } */
  const phones = new Map();
  let version;
  let closed = false;

  const within = (promise, ms) =>
    new Promise((resolve, reject) => {
      const t = timers.set(() => reject(new Error("it took too long")), ms);
      promise.then(resolve, reject).finally(() => timers.clear(t));
    });

  function set(phone, change) {
    const changed = Object.keys(change).some((k) => phone[k] !== change[k]);
    Object.assign(phone, change);
    if (changed) onChange();
  }

  /** Cuts a connection: whatever it was still doing can't send any more, and its events are ignored. */
  function cut(phone) {
    timers.clear(phone.timer);
    const { conn } = phone;
    phone.conn = null;
    if (!conn) return;
    conn.dead = true;
    try {
      Promise.resolve(conn.sock.end(undefined)).catch(() => {});
    } catch {
      // Already closed.
    }
  }

  function connect(phone) {
    cut(phone);
    if (closed || phones.get(phone.id) !== phone) return;
    /** `message`: the one being handed over; `begun` once WhatsApp may have been given it. */
    const conn = { dead: false, sock: null, message: null };
    phone.conn = conn;
    const { login } = phone;
    let sock;
    try {
      sock = makeWASocket({
        ...(version ? { version } : {}),
        auth: { creds: login.creds, keys: makeCacheableSignalKeyStore(login.keys, silent) },
        logger: silent,
        browser: Browsers.windows("Desktop"),
        // The phone keeps getting its own notifications.
        markOnlineOnConnect: false,
        syncFullHistory: false,
        shouldSyncHistoryMessage: () => false,
        shouldIgnoreJid: (jid) => typeof jid === "string" && /@(g\.us|broadcast|newsletter)$/.test(jid),
        mediaCache: phone.uploads,
        patchMessageBeforeSending: (message) => {
          if (conn.dead) throw new Error("the connection was cut");
          if (conn.message) conn.message.begun = true;
          return message;
        },
      });
    } catch {
      retry(phone);
      return;
    }
    conn.sock = sock;

    sock.ev.on("creds.update", (update) => {
      if (conn.dead) return;
      Object.assign(login.creds, update);
      try {
        login.save();
      } catch {
        // The disk refused it; the next change is saved with everything before it.
      }
    });
    sock.ws.on("CB:ack,class:message", (node) => {
      const { id, error } = node?.attrs ?? {};
      if (!error) phone.waiting.get(id)?.({ outcome: "sent" });
      else if (error === String(NACK_REASONS.SenderReachoutTimelocked)) phone.waiting.get(id)?.({ outcome: "restricted", error: `WhatsApp restricted this phone (${error})` });
      else phone.waiting.get(id)?.({ outcome: "failed", error: `WhatsApp refused it (${error})` });
    });
    // Delivered to the other phone, even when the answer itself was lost with the connection.
    sock.ev.on("messages.update", (updates) => {
      for (const { key, update } of updates) {
        if (key?.fromMe && update?.status >= 2) phone.waiting.get(key.id)?.({ outcome: "sent" });
      }
    });
    sock.ev.on("connection.update", ({ connection, lastDisconnect, qr }) => {
      if (conn.dead) return;
      if (qr) {
        phone.failures = 0;
        set(phone, { qr, state: "linking" });
      }
      if (connection === "open") {
        phone.failures = 0;
        set(phone, { state: "connected", mobile: numberOf(login.creds.me?.id), qr: null });
      }
      if (connection === "close") ended(phone, lastDisconnect?.error?.output?.statusCode);
    });
  }

  function ended(phone, code) {
    cut(phone);
    const linked = !!login(phone);
    if ([DisconnectReason.loggedOut, DisconnectReason.forbidden, DisconnectReason.multideviceMismatch].includes(code)) {
      // Unlinked from the phone itself, or by WhatsApp: only a new code brings it back.
      lose(phone);
      return;
    }
    set(phone, { state: linked ? "offline" : "linking", qr: null });
    // Right after the scan WhatsApp asks for a new connection; an unscanned code runs out and is renewed.
    if (code === DisconnectReason.restartRequired || (!linked && code === DisconnectReason.timedOut)) {
      phone.timer = timers.set(() => connect(phone), 200);
      return;
    }
    // This version of WhatsApp Web is too old for WhatsApp: ask it for the current one.
    if (code === 405 && !version) {
      void baileys
        .fetchLatestWaWebVersion()
        .then((v) => (version = v.version))
        .catch(() => {})
        .finally(() => retry(phone));
      return;
    }
    retry(phone);
  }

  const login = (phone) => phone.login?.creds.me?.id;

  function retry(phone) {
    if (closed || phones.get(phone.id) !== phone) return;
    const ms = RECONNECT_MS[Math.min(phone.failures, RECONNECT_MS.length - 1)];
    phone.failures += 1;
    timers.clear(phone.timer);
    phone.timer = timers.set(() => connect(phone), ms);
  }

  function lose(phone) {
    cut(phone);
    phone.login = null;
    logins.erase(phone.id);
    set(phone, { state: "unlinked", qr: null });
  }

  function add(id, link, state) {
    const uploads = new Map();
    const phone = {
      id,
      link,
      state,
      mobile: null,
      qr: null,
      login: null,
      conn: null,
      failures: 0,
      timer: null,
      waiting: new Map(),
      checked: null,
      uploads: {
        get: (k) => {
          const kept = uploads.get(k);
          return kept && timers.now() - kept.at < UPLOAD_KEEP_MS ? kept.value : undefined;
        },
        set: (k, value) => {
          if (uploads.size > 200) uploads.clear();
          uploads.set(k, { value, at: timers.now() });
          return true;
        },
        del: (k) => uploads.delete(k),
        flushAll: () => uploads.clear(),
      },
    };
    phones.set(id, phone);
    return phone;
  }

  /** Logs out of WhatsApp when it can, and erases the login either way. */
  async function forget(id) {
    const phone = phones.get(id);
    phones.delete(id);
    if (phone?.conn && phone.state === "connected") {
      const { conn } = phone;
      await within(conn.sock.logout(), 10_000).catch(() => {});
    }
    if (phone) cut(phone);
    logins.erase(id);
  }

  /** Makes the phones what the server wants: `[{ id, want: "link" | "run" | "off", link }]`. */
  async function apply(list) {
    const wanted = new Map(list.map((p) => [p.id, p]));
    for (const id of new Set([...phones.keys(), ...logins.ids()])) {
      const want = wanted.get(id);
      const link = phones.get(id)?.link ?? logins.linkOf(id);
      if (!want || want.want === "off" || want.link !== link) await forget(id);
    }
    for (const { id, want, link } of list) {
      if (want === "off" || phones.has(id)) continue;
      // Linked by now, but its login isn't here (erased, or damaged): it has to be linked again.
      const missing = want === "run" && logins.linkOf(id) !== link;
      const phone = add(id, link, missing ? "unlinked" : want === "link" ? "linking" : "offline");
      if (missing) continue;
      try {
        phone.login = logins.open(id, link);
      } catch {
        // The disk refused it: tried again at the next check-in, without holding up the others.
        phones.delete(id);
        continue;
      }
      if (login(phone)) phone.state = "offline";
      else if (want === "run") {
        lose(phone);
        continue;
      }
      phone.mobile = numberOf(login(phone));
      connect(phone);
    }
  }

  const report = () => [...phones.values()].map(({ id, link, state, mobile, qr }) => ({ id, link, state, mobile, qr }));

  const notSent = (error) => ({ outcome: "notSent", error });

  async function contentOf(part) {
    if (part.kind === "text") return { text: part.text, linkPreview: null };
    const file = await media.get(part.media.url);
    if (!file.path) return file;
    const { mimetype, fileName } = part.media;
    const upload = { url: file.path };
    // Named even when there is none: the upload cache would otherwise bring back the last one's.
    const caption = part.caption || undefined;
    if (part.kind === "image") {
      const small = await thumbnail(file.path).catch(() => null);
      return { image: upload, mimetype, caption, jpegThumbnail: null, ...small };
    }
    if (part.kind === "video") return { video: upload, mimetype, caption, jpegThumbnail: null };
    return { document: upload, mimetype, fileName, caption };
  }

  /**
   * Sends one message and resolves to what WhatsApp said: `sent`, `failed`, `restricted`,
   * `noWhatsApp`; `notSent` and `fileFailed` when it certainly did not go; `unsure` when it was
   * handed over and no answer came.
   */
  async function send(id, mobile, part) {
    const phone = phones.get(id);
    if (!phone || phone.state !== "connected") return notSent("the phone is not connected");
    const content = await contentOf(part);
    if (content.error) return { outcome: content.gone ? "fileFailed" : "notSent", error: content.error };

    const { conn } = phone;
    if (!conn || phone.state !== "connected") return notSent("the phone is not connected");
    if (phone.checked?.mobile !== mobile) {
      let found;
      try {
        found = await within(conn.sock.onWhatsApp(toDigits(mobile)), LOOKUP_MS);
      } catch (err) {
        return notSent(`the number could not be looked up: ${err.message}`);
      }
      if (!found) return notSent("the number could not be looked up");
      const hit = found.find((f) => f.exists);
      if (!hit) return { outcome: "noWhatsApp" };
      phone.checked = { mobile, jid: hit.jid };
    }
    if (conn.dead) return notSent("the connection was lost");

    const messageId = generateMessageIDV2(conn.sock.user?.id);
    const message = { begun: false };
    conn.message = message;
    const answer = new Promise((resolve) => phone.waiting.set(messageId, resolve));
    try {
      let problem = null;
      try {
        await within(conn.sock.sendMessage(phone.checked.jid, content, { messageId }), SEND_MS);
      } catch (err) {
        problem = err;
        if (!message.begun) {
          // Still under way, it could go after all: cutting the connection makes sure it doesn't.
          if (!conn.dead) {
            set(phone, { state: "offline" });
            connect(phone);
          }
          return notSent(err.message);
        }
      }
      const said = await within(answer, ANSWER_MS).catch(() => null);
      return said ?? { outcome: "unsure", error: problem ? problem.message : "no answer from WhatsApp" };
    } finally {
      phone.waiting.delete(messageId);
      if (conn.message === message) conn.message = null;
    }
  }

  /** Closes the connections and keeps the logins. */
  function close() {
    closed = true;
    for (const phone of phones.values()) cut(phone);
  }

  return { apply, report, send, close };
}

module.exports = { createPhones, toDigits, numberOf, ANSWER_MS, SEND_MS, LOOKUP_MS };
