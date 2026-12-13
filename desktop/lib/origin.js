"use strict";

function parse(url) {
  if (typeof url !== "string") return null;
  try {
    return new URL(url);
  } catch {
    return null;
  }
}

/** True only for an http(s) URL on exactly the configured origin (scheme, host and port). */
function isAllowedUrl(target, configuredUrl) {
  const t = parse(target);
  const c = parse(configuredUrl);
  if (!t || !c) return false;
  if (t.protocol !== "http:" && t.protocol !== "https:") return false;
  return t.origin === c.origin;
}

/** True for URLs that may be handed to the default browser: http(s) only. */
function isExternalAllowed(target) {
  const t = parse(target);
  return !!t && (t.protocol === "http:" || t.protocol === "https:");
}

module.exports = { isAllowedUrl, isExternalAllowed };
