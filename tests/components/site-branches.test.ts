import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { BranchList } from "@/components/site/BranchList";
import type { Locale } from "@/i18n/config";
import ar from "@/i18n/dictionaries/ar.json";
import en from "@/i18n/dictionaries/en.json";
import type { SiteBranch } from "@/server/site/types";

const DICTS = { ar, en } as const;

function branch(over: Partial<SiteBranch> = {}): SiteBranch {
  return {
    id: "b1",
    code: "main",
    name: "فرع المعادي",
    nameEn: "Maadi branch",
    address: "شارع ٩، المعادي",
    addressEn: "9 Street, Maadi",
    mapUrl: "https://maps.app.goo.gl/abc",
    phones: null,
    ...over,
  };
}

function render(branches: SiteBranch[], locale: Locale): string {
  return renderToStaticMarkup(
    createElement(BranchList, { branches, locale, t: DICTS[locale].site.branches }),
  );
}

const amp = (s: string) => s.replace(/&/g, "&amp;");
/** React escapes `'` in text as `&#x27;`. */
const text = (s: string) => s.replace(/'/g, "&#x27;");

describe("BranchList", () => {
  it("shows the Arabic name as typed, inside dir=auto, to an English visitor when there is no nameEn", () => {
    const html = render([branch({ nameEn: null })], "en");
    expect(html).toMatch(/<[a-z0-9]+[^>]*dir="auto"[^>]*>فرع المعادي<\//);
    // The heading itself keeps the page's direction, so it stays aligned with the page.
    expect(html).not.toMatch(/<h[23][^>]*\sdir=/);
  });

  it("shows the English name in English when it is filled", () => {
    const html = render([branch()], "en");
    expect(html).toMatch(/dir="auto"[^>]*>Maadi branch</);
    expect(html).not.toContain("فرع المعادي");
  });

  it("prefers addressEn in English, and the Arabic address in Arabic", () => {
    const enHtml = render([branch()], "en");
    expect(enHtml).toMatch(/dir="auto"[^>]*>9 Street, Maadi</);
    expect(enHtml).not.toContain("شارع ٩، المعادي");
    const arHtml = render([branch()], "ar");
    expect(arHtml).toMatch(/dir="auto"[^>]*>شارع ٩، المعادي</);
    expect(arHtml).not.toContain("9 Street");
  });

  it("falls back to the Arabic address in English when addressEn is blank", () => {
    const html = render([branch({ addressEn: "  " })], "en");
    expect(html).toMatch(/dir="auto"[^>]*>شارع ٩، المعادي</);
  });

  it("says the address is coming when there is none", () => {
    for (const locale of ["ar", "en"] as const) {
      const html = render([branch({ address: null, addressEn: null })], locale);
      expect(html).toContain(text(DICTS[locale].site.branches.noAddress));
    }
  });

  it("links a Google Maps URL in a new tab, safely", () => {
    const html = render([branch()], "en");
    expect(html).toMatch(
      /<a[^>]*href="https:\/\/maps\.app\.goo\.gl\/abc"[^>]*>/,
    );
    const a = /<a[^>]*href="https:\/\/maps\.app\.goo\.gl\/abc"[^>]*>/.exec(html)?.[0] ?? "";
    expect(a).toContain('target="_blank"');
    expect(a).toContain('rel="noopener noreferrer"');
    expect(html).toContain(en.site.branches.map);
  });

  it("renders no link for a map URL that isn't Google Maps over https", () => {
    for (const mapUrl of ["https://evil.example/x", "http://maps.google.com/x", "javascript:alert(1)"]) {
      const html = render([branch({ mapUrl })], "en");
      expect(html).not.toContain(amp(mapUrl));
      expect(html).not.toContain("<a");
      expect(html).not.toContain(en.site.branches.map);
    }
    expect(render([branch({ mapUrl: null })], "en")).not.toContain("<a");
  });

  it("shows the empty message when there are no branches", () => {
    for (const locale of ["ar", "en"] as const) {
      const html = render([], locale);
      expect(html).toContain(text(DICTS[locale].site.branches.empty));
      expect(html).not.toContain("<li");
    }
  });

  it("lists every branch it is given", () => {
    const html = render([branch(), branch({ id: "b2", code: "nasr", name: "فرع مدينة نصر", nameEn: null })], "ar");
    expect(html.match(/<li/g)).toHaveLength(2);
    expect(html).toContain("فرع مدينة نصر");
  });

  it("never renders phones, even when a row carries them", () => {
    const withPhones = { ...branch(), phones: ["01012345678"] } as unknown as SiteBranch;
    for (const locale of ["ar", "en"] as const) {
      const html = render([withPhones], locale);
      expect(html).not.toContain("phones");
      expect(html).not.toContain("01012345678");
    }
  });
});
