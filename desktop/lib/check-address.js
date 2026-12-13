"use strict";

const { parseAddress } = require("./address");

const CHECK_PATH = "/ar/login";
const DEFAULT_TIMEOUT_MS = 5000;

/**
 * Checks that an address answers: a GET to `<origin>/ar/login` must return 200
 * within the timeout. Redirects count as a failure. No cookies are sent.
 * Resolves to `{ ok: true, url }` or `{ ok: false, reason }`; it never rejects.
 * Reasons: "invalid", "insecure", "timeout", "network" or "status-<code>".
 */
async function checkAddress(input, { fetchImpl = globalThis.fetch, timeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
  const parsed = parseAddress(input);
  if (!parsed.ok) return { ok: false, reason: parsed.reason };
  const { url } = parsed;

  const controller = new AbortController();
  let timer;
  const timeout = new Promise((resolve) => {
    timer = setTimeout(() => {
      controller.abort();
      resolve({ ok: false, reason: "timeout" });
    }, timeoutMs);
  });

  const request = (async () => {
    try {
      const res = await fetchImpl(url + CHECK_PATH, {
        method: "GET",
        redirect: "manual",
        cache: "no-store",
        credentials: "omit",
        signal: controller.signal,
      });
      // Only the status matters; don't download the page.
      if (res && res.body && typeof res.body.cancel === "function") {
        res.body.cancel().catch(() => {});
      }
      if (res && res.status === 200) return { ok: true, url };
      return { ok: false, reason: `status-${res ? res.status : "none"}` };
    } catch {
      return { ok: false, reason: "network" };
    }
  })();

  try {
    return await Promise.race([request, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

module.exports = { checkAddress, CHECK_PATH, DEFAULT_TIMEOUT_MS };
