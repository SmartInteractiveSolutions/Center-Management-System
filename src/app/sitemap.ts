import type { MetadataRoute } from "next";
import { LOCALES } from "@/i18n/config";
import { SITE_PAGES, siteAlternates, siteUrl } from "@/lib/site-url";

export default function sitemap(): MetadataRoute.Sitemap {
  const abs = (path: string) => new URL(path, siteUrl()).href;
  return SITE_PAGES.flatMap((page) =>
    LOCALES.map((lang) => {
      const { canonical, languages } = siteAlternates(lang, page);
      return {
        url: abs(canonical),
        alternates: {
          languages: {
            ar: abs(languages.ar),
            en: abs(languages.en),
            "x-default": abs(languages["x-default"]),
          },
        },
      };
    }),
  );
}
