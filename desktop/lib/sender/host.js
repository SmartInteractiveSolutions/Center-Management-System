"use strict";

const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { ensureDir, replaceFile } = require("./files");

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TOKEN = /^[A-Za-z0-9_-]{43}$/;
const RESTART_MS = [2_000, 10_000, 60_000];
/** Up this long, the worker is taken as well again. */
const SETTLED_MS = 10 * 60 * 1000;
/** A message being handed over may finish; Windows and people don't wait for longer. */
const STOP_MS = 12_000;
const FORGET_MS = 25_000;

/**
 * The main process's side of sending: keeps this computer's key (encrypted by Windows for this
 * user), runs the worker and starts it again when it dies. One computer sends for one site.
 *
 * - `fork()` starts the worker process; `safeStorage` is Electron's.
 * - `onChange({ active, online, busy })` tells the app what to show; `busy` while messages are
 *   going out one after another.
 */
function createHost({ dir, version, fork, safeStorage, makeThumbnail = () => null, onChange = () => {} }) {
  const file = path.join(dir, "sender.json");
  const dataDir = path.join(dir, "sender");
  let kept = null;
  let worker = null;
  let crashes = 0;
  let restart = null;
  let status = { online: false, busy: false };

  function load() {
    try {
      const { url, id, secret } = JSON.parse(fs.readFileSync(file, "utf8"));
      const { token, key } = JSON.parse(safeStorage.decryptString(Buffer.from(secret, "base64")));
      if (typeof url === "string" && UUID.test(id) && TOKEN.test(token) && typeof key === "string") return { url, id, token, key };
    } catch {
      // Not a sender, or its key belongs to another Windows user.
    }
    return null;
  }

  const tell = () => onChange({ active: !!kept, ...status });

  function run() {
    clearTimeout(restart);
    const child = fork();
    const startedAt = Date.now();
    worker = { child, stopped: null };
    const mine = worker;
    child.on("message", (message) => void hear(mine, message));
    child.once("exit", () => {
      mine.stopped?.();
      if (worker !== mine) return;
      worker = null;
      if (!kept) return;
      crashes = Date.now() - startedAt > SETTLED_MS ? 0 : crashes + 1;
      status = { online: false, busy: false };
      tell();
      restart = setTimeout(run, RESTART_MS[Math.min(Math.max(crashes - 1, 0), RESTART_MS.length - 1)]);
    });
    child.postMessage({ type: "start", url: kept.url, token: kept.token, key: kept.key, dir: dataDir, version });
  }

  async function hear(from, message) {
    if (message.type === "stopped") from.stopped?.();
    if (from !== worker) return;
    if (message.type === "status") {
      status = { online: message.online, busy: message.sending || (message.online && message.nextMs <= 60_000) };
      tell();
    }
    if (message.type === "thumbnail") {
      let value = null;
      const target = path.resolve(String(message.file));
      if (target.startsWith(path.resolve(dataDir) + path.sep)) {
        try {
          value = await makeThumbnail(target);
        } catch {
          // Sent without one.
        }
      }
      from.child.postMessage({ type: "thumbnail", id: message.id, value });
    }
    // The key was taken back on the site; the worker has logged the phones out already.
    if (message.type === "removed") await drop();
    if (message.type === "failed") {
      console.error("sender:", message.error);
      from.child.kill();
    }
  }

  async function stopWorker({ forget = false } = {}) {
    clearTimeout(restart);
    const w = worker;
    worker = null;
    if (!w) return;
    await new Promise((resolve) => {
      const timer = setTimeout(resolve, forget ? FORGET_MS : STOP_MS);
      w.stopped = () => {
        clearTimeout(timer);
        resolve();
      };
      w.child.postMessage({ type: "stop", forget });
    });
    w.child.kill();
  }

  /** Forgets the key and the phones' logins. */
  async function drop() {
    kept = null;
    await stopWorker({ forget: true });
    fs.rmSync(file, { force: true });
    fs.rmSync(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    status = { online: false, busy: false };
    tell();
  }

  return {
    start() {
      kept = load();
      if (kept) run();
      tell();
    },
    active: () => !!kept,
    /** Which sending computer this is for that site, or null. */
    status: (url) => ({ senderId: kept && kept.url === url ? kept.id : null }),
    async register(url, input) {
      const { id, token } = input && typeof input === "object" ? input : {};
      if (typeof id !== "string" || !UUID.test(id) || typeof token !== "string" || !TOKEN.test(token)) return { ok: false };
      if (!safeStorage.isEncryptionAvailable()) return { ok: false };
      // The key it had is another computer's by now, or another site's.
      if (kept) await drop();
      try {
        const key = crypto.randomBytes(32).toString("base64");
        ensureDir(dir);
        const secret = safeStorage.encryptString(JSON.stringify({ token, key })).toString("base64");
        replaceFile(file, JSON.stringify({ url, id, secret }), { flush: true });
        kept = { url, id, token, key };
      } catch {
        kept = null;
        return { ok: false };
      }
      crashes = 0;
      run();
      tell();
      return { ok: true };
    },
    wake: () => worker?.child.postMessage({ type: "wake" }),
    /** Before the app closes: the message being sent finishes, and the logins are kept. */
    stop: () => stopWorker(),
  };
}

module.exports = { createHost };
