import { afterEach, describe, expect, it, vi } from "vitest";
import { SITE_PAGES, siteAlternates, siteUrl } from "@/lib/site-url";

afterEach(() => vi.unstubAllEnvs());

describe("siteUrl", () => {
  it("defaults to localhost:3000", () => {
    vi.stubEnv("SITE_URL", "");
    delete process.env.SITE_URL;
    expect(siteUrl().origin).toBe("http://localhost:3000");
  });
  it("reads SITE_URL", () => {
    vi.stubEnv("SITE_URL", "https://saqr.example");
    expect(siteUrl().origin).toBe("https://saqr.example");
  });
});

describe("siteAlternates", () => {
  it("builds canonical and hreflang paths", () => {
    expect(siteAlternates("en", "/teachers")).toEqual({
      canonical: "/en/teachers",
      languages: { ar: "/ar/teachers", en: "/en/teachers", "x-default": "/ar/teachers" },
    });
    expect(siteAlternates("ar", "/teachers").canonical).toBe("/ar/teachers");
  });
  it("maps the home page to /ar and /en", () => {
    expect(siteAlternates("en", "/")).toEqual({
      canonical: "/en",
      languages: { ar: "/ar", en: "/en", "x-default": "/ar" },
    });
  });
  it("lists four pages", () => {
    expect(SITE_PAGES).toEqual(["/", "/branches", "/teachers", "/timetable"]);
  });
});
