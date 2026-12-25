"use strict";

const SYNC_MS = 45_000;
const SIGNAL_MS = 20_000;

/** The site's two addresses for a sending computer. `sync` throws when there was no usable answer. */
function createSite({ url, token, fetchImpl = fetch }) {
  async function sync(body) {
    const res = await fetchImpl(`${url}/api/sender/sync`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(SYNC_MS),
      redirect: "error",
      cache: "no-store",
    });
    const answer = await res.json().catch(() => null);
    // Only the site's own word forgets the phones, never a proxy's or a login page's 401.
    if (res.status === 401 && answer?.removed === true) return { removed: true };
    if (res.status === 409 && Number.isSafeInteger(answer?.stale)) return { stale: answer.stale };
    if (!res.ok || !Array.isArray(answer?.phones) || !Array.isArray(answer?.jobs) || !Number.isFinite(answer?.nextMs)) {
      throw new Error(`the site answered ${res.status}`);
    }
    return { answer };
  }

  async function signal() {
    const res = await fetchImpl(`${url}/api/sender/signal`, { signal: AbortSignal.timeout(SIGNAL_MS), redirect: "error", cache: "no-store" });
    if (!res.ok) throw new Error(`the site answered ${res.status}`);
    const { signal: value } = await res.json();
    return typeof value === "string" ? value : null;
  }

  return { sync, signal };
}

/** Looks at the site's signal every `everyMs` and calls `onChange` when it is a new one. */
function watchSignal({ read, onChange, everyMs = SIGNAL_MS }) {
  let last = null;
  let looking = false;
  const timer = setInterval(async () => {
    if (looking) return;
    looking = true;
    try {
      const value = await read();
      if (value && last && value !== last) onChange();
      if (value) last = value;
    } catch {
      // No internet; the check-ins have their own retries.
    } finally {
      looking = false;
    }
  }, everyMs);
  return () => clearInterval(timer);
}

module.exports = { createSite, watchSignal };
