"use strict";

/**
 * Turns what someone typed into a site origin such as `https://example.com`
 * or `http://localhost:3000`. Returns null when it is not a usable http(s) address.
 * A missing scheme becomes http:// for local addresses and https:// for the rest.
 */
function normalizeAddress(input) {
  if (typeof input !== "string") return null;
  let text = input.trim();
  if (!text || text.length > 2048) return null;
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(text)) {
    // "javascript:..." or "mailto:..." is a scheme; "localhost:3000" is a host and port.
    if (/^[a-z][a-z0-9+.-]*:(?!\d)/i.test(text)) return null;
    const local = /^(localhost|127\.|10\.|192\.168\.|\[::1\])/i.test(text);
    text = (local ? "http://" : "https://") + text;
  }
  let parsed;
  try {
    parsed = new URL(text);
  } catch {
    return null;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
  if (!parsed.hostname || parsed.username || parsed.password) return null;
  return parsed.origin;
}

module.exports = { normalizeAddress };
