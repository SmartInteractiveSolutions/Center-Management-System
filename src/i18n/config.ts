export const LOCALES = ["ar", "en"] as const;
export type Locale = (typeof LOCALES)[number];
export const DEFAULT_LOCALE: Locale = "ar";
export const LOCALE_COOKIE = "saqr_locale";

export function isLocale(v: unknown): v is Locale {
  return typeof v === "string" && (LOCALES as readonly string[]).includes(v);
}

export function dirOf(l: Locale): "rtl" | "ltr" {
  return l === "ar" ? "rtl" : "ltr";
}

/** Prefixes a site path (optionally with a query string) with the locale segment. */
export function localizePath(l: Locale, path: string): string {
  if (path === "/") return `/${l}`;
  // "/?x=1" and "/#x" keep the query or fragment directly after the locale segment.
  if (path.startsWith("/?") || path.startsWith("/#")) return `/${l}${path.slice(1)}`;
  return `/${l}${path}`;
}

/**
 * Re-targets a site path (as seen in the address bar) to another locale, keeping the
 * query string and fragment. Anything that is not a plain same-site absolute path
 * (empty, relative, `//host`, `/\host`, `https://...`, or anything holding a control
 * character, which browsers strip from URLs) collapses to the locale root, so a forged
 * value can never redirect off-site.
 */
export function switchLocalePath(path: string, to: Locale): string {
  if (
    !path.startsWith("/") ||
    path.startsWith("//") ||
    path.startsWith("/\\") ||
    /[\x00-\x1f\x7f]/.test(path)
  )
    return `/${to}`;
  let rest = path.replace(/^\/(?:ar|en)(?=$|[/?#])/, "");
  if (rest === "" || rest.startsWith("?") || rest.startsWith("#")) rest = `/${rest}`;
  return localizePath(to, rest);
}
