"use strict";

const ALLOWED_KEYS = new Set(["silent", "copies"]);

/**
 * Checks what the site passed to `saqrDesktop.print`.
 * Returns `{ ok: true, value: { silent, copies } }` or `{ ok: false, error }`.
 * `silent` must be a boolean and `copies` a whole number from 1 to 10; both are optional.
 */
function validatePrintOptions(input) {
  if (input === undefined || input === null) {
    return { ok: true, value: { silent: false, copies: 1 } };
  }
  if (typeof input !== "object" || Array.isArray(input)) {
    return { ok: false, error: "options must be an object" };
  }
  const proto = Object.getPrototypeOf(input);
  if (proto !== Object.prototype && proto !== null) {
    return { ok: false, error: "options must be a plain object" };
  }
  for (const key of Object.keys(input)) {
    if (!ALLOWED_KEYS.has(key)) return { ok: false, error: `unknown option: ${key}` };
  }
  const silent = input.silent === undefined ? false : input.silent;
  if (typeof silent !== "boolean") return { ok: false, error: "silent must be a boolean" };
  const copies = input.copies === undefined ? 1 : input.copies;
  if (!Number.isInteger(copies) || copies < 1 || copies > 10) {
    return { ok: false, error: "copies must be a whole number from 1 to 10" };
  }
  return { ok: true, value: { silent, copies } };
}

module.exports = { validatePrintOptions };
