"use strict";

// Loopback and private-network hosts: the only places plain http:// is accepted.
// The lookahead stops "localhost.evil.com" or "10.example.com" from counting as local.
const LOCAL_PREFIX =
  /^(localhost|127(\.\d+){3}|10(\.\d+){3}|192\.168(\.\d+){2}|172\.(1[6-9]|2\d|3[01])(\.\d+){2}|\[::1\])(?=[:/]|$)/i;

function isLocalHost(hostname) {
  return LOCAL_PREFIX.test(hostname) && LOCAL_PREFIX.exec(hostname)[0].length === hostname.length;
}

/**
 * Turns what someone typed into a site origin such as `https://example.com`
 * or `http://localhost:3000`.
 * Returns `{ ok: true, url }`, or `{ ok: false, reason }` where reason is
 * "invalid" (not a usable address) or "insecure" (http:// to a host that is not local).
 * A missing scheme becomes http:// for local addresses and https:// for the rest.
 */
function parseAddress(input) {
  if (typeof input !== "string") return { ok: false, reason: "invalid" };
  let text = input.trim();
  if (!text || text.length > 2048) return { ok: false, reason: "invalid" };
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(text)) {
    // "javascript:..." or "mailto:..." is a scheme; "localhost:3000" is a host and port.
    if (/^[a-z][a-z0-9+.-]*:(?!\d)/i.test(text)) return { ok: false, reason: "invalid" };
    text = (LOCAL_PREFIX.test(text) ? "http://" : "https://") + text;
  }
  let parsed;
  try {
    parsed = new URL(text);
  } catch {
    return { ok: false, reason: "invalid" };
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return { ok: false, reason: "invalid" };
  if (!parsed.hostname || parsed.username || parsed.password) return { ok: false, reason: "invalid" };
  if (parsed.protocol === "http:" && !isLocalHost(parsed.hostname)) return { ok: false, reason: "insecure" };
  return { ok: true, url: parsed.origin };
}

/** The origin for an address, or null when it is not acceptable. */
function normalizeAddress(input) {
  const result = parseAddress(input);
  return result.ok ? result.url : null;
}

module.exports = { parseAddress, normalizeAddress, isLocalHost };
