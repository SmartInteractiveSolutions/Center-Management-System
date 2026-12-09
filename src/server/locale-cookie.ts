/**
 * How the `saqr_locale` cookie is written (language switch and sign-in). Readable by
 * the client on purpose: it only holds "ar" or "en" and is never trusted unvalidated.
 */
export const LOCALE_COOKIE_OPTIONS = {
  path: "/",
  maxAge: 31536000,
  sameSite: "lax",
  httpOnly: false,
} as const;
