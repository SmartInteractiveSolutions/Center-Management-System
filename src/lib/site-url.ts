import { LOCALES, localizePath, type Locale } from "@/i18n/config";

/** The public website's pages, as paths without a language. */
export const SITE_PAGES = ["/", "/branches", "/teachers", "/timetable"] as const;
export type SitePage = (typeof SITE_PAGES)[number];

/** The site's absolute origin (`SITE_URL`, default `http://localhost:3000`). */
export function siteUrl(): URL {
  return new URL(process.env.SITE_URL || "http://localhost:3000");
}

/** The canonical path (`/links` is the card's QR landing page: it has alternates but is left out of the sitemap) and `hreflang` alternates (relative paths) for a page. */
export function siteAlternates(
  lang: Locale,
  page: SitePage | "/links",
): { canonical: string; languages: Record<"ar" | "en" | "x-default", string> } {
  const [ar, en] = LOCALES.map((l) => localizePath(l, page));
  return { canonical: localizePath(lang, page), languages: { ar, en, "x-default": ar } };
}
