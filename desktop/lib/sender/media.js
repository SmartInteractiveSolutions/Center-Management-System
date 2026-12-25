"use strict";

const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { Readable } = require("node:stream");
const { pipeline } = require("node:stream/promises");
const { ensureDir } = require("./files");

const HOST_SUFFIX = ".public.blob.vercel-storage.com";
const DOWNLOAD_MS = 5 * 60 * 1000;
const KEEP_MS = 2 * 24 * 60 * 60 * 1000;

/** Only files of the site's own storage are ever fetched. */
function isCampaignFile(url) {
  try {
    const u = new URL(url);
    return u.protocol === "https:" && u.hostname.endsWith(HOST_SUFFIX) && !u.username && !u.password && !u.port;
  } catch {
    return false;
  }
}

/**
 * The campaigns' pictures and files, downloaded once each. `get(url)` resolves to `{ path }`,
 * `{ gone: true, error }` when there is no such file, or `{ error }` when it may work later.
 */
function createMedia({ dir, fetchImpl = fetch }) {
  const loading = new Map();

  function sweep(now = Date.now()) {
    let names = [];
    try {
      names = fs.readdirSync(dir);
    } catch {
      return;
    }
    for (const name of names) {
      const file = path.join(dir, name);
      try {
        if (now - fs.statSync(file).mtimeMs > KEEP_MS) fs.rmSync(file, { force: true });
      } catch {
        // In use, or gone already.
      }
    }
  }

  async function load(url, file) {
    try {
      const now = new Date();
      fs.utimesSync(file, now, now);
      return { path: file };
    } catch {
      // Not here yet.
    }
    const tmp = `${file}.${crypto.randomUUID()}.tmp`;
    try {
      const res = await fetchImpl(url, { signal: AbortSignal.timeout(DOWNLOAD_MS), redirect: "error" });
      if (!res.ok) {
        await res.body?.cancel().catch(() => {});
        const error = `the file answered ${res.status}`;
        return res.status >= 400 && res.status < 500 && ![408, 429].includes(res.status) ? { gone: true, error } : { error };
      }
      ensureDir(dir);
      await pipeline(Readable.fromWeb(res.body), fs.createWriteStream(tmp));
      fs.renameSync(tmp, file);
      return { path: file };
    } catch (err) {
      fs.rmSync(tmp, { force: true });
      return { error: `the file could not be downloaded: ${err.message}` };
    }
  }

  function get(url) {
    if (!isCampaignFile(url)) return Promise.resolve({ gone: true, error: "not one of the site's files" });
    const file = path.join(dir, crypto.createHash("sha256").update(url).digest("hex"));
    if (!loading.has(file)) loading.set(file, load(url, file).finally(() => loading.delete(file)));
    return loading.get(file);
  }

  return { get, sweep };
}

module.exports = { createMedia, isCampaignFile };
