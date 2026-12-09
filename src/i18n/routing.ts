import { DEFAULT_LOCALE, isLocale, localizePath } from "./config";

/**
 * Where the proxy sends a request whose path does not start with a locale segment:
 * the same path under the cookie's locale, or under Arabic when the cookie is
 * missing or not exactly a supported locale. Returns null when the path already
 * starts with `/ar` or `/en` as a whole segment (so `/AR/x`, `/english` and `/ar-EG`
 * are not locales and get prefixed). Pure; the caller re-attaches the query string.
 */
export function resolveLocaleRedirect(pathname: string, cookie: string | undefined): string | null {
  if (isLocale(pathname.split("/")[1])) return null;
  return localizePath(isLocale(cookie) ? cookie : DEFAULT_LOCALE, pathname);
}
