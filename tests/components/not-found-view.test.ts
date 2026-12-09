import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { AdminNotFound } from "@/components/AdminNotFound";
import { NotFoundView } from "@/components/NotFoundView";
import type { Locale } from "@/i18n/config";
import ar from "@/i18n/dictionaries/ar.json";
import en from "@/i18n/dictionaries/en.json";

// AdminNotFound reads the page's language from the root param; here it is set per test.
const page = vi.hoisted(() => ({ locale: "ar" as Locale }));
vi.mock("server-only", () => ({}));
vi.mock("@/i18n/current-locale", () => ({ currentLocale: async () => page.locale }));

describe("NotFoundView", () => {
  for (const [locale, dict] of [
    ["ar", ar],
    ["en", en],
  ] as const) {
    it(`renders ${locale}'s not-found title, body and home link`, () => {
      const html = renderToStaticMarkup(createElement(NotFoundView, { locale, t: dict.notFound }));
      expect(html).toContain("<main");
      expect(html).toMatch(new RegExp(`<h1[^>]*>${dict.notFound.title}</h1>`));
      expect(html).toContain(dict.notFound.body.replace(/'/g, "&#x27;"));
      expect(html).toContain(`href="/${locale}"`);
      expect(html).toContain(dict.notFound.home);
    });
  }
});

describe("AdminNotFound", () => {
  for (const [locale, dict] of [
    ["ar", ar],
    ["en", en],
  ] as const) {
    it(`sends ${locale}'s "back" button to the dashboard, not to the public website`, async () => {
      page.locale = locale;
      const html = renderToStaticMarkup(await AdminNotFound());
      expect(html).toMatch(new RegExp(`<h1[^>]*>${dict.notFound.title}</h1>`));
      expect(html).toContain(`href="/${locale}/admin"`);
      expect(html).not.toContain(`href="/${locale}"`);
      expect(html).toContain(dict.notFound.home);
    });
  }
});
