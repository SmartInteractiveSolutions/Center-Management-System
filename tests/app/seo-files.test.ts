import { describe, expect, it } from "vitest";
import robots from "@/app/robots";
import sitemap from "@/app/sitemap";
import { siteUrl } from "@/lib/site-url";

describe("robots", () => {
  it("hides the admin area and the API, and points at the sitemap", () => {
    const r = robots();
    const rules = Array.isArray(r.rules) ? r.rules : [r.rules];
    const disallow = rules.flatMap((x) => x.disallow ?? []);
    expect(disallow).toEqual(expect.arrayContaining(["/ar/admin", "/en/admin", "/api/"]));
    expect(r.sitemap).toBe(`${siteUrl()}sitemap.xml`);
  });
});

describe("sitemap", () => {
  it("lists 4 pages in 2 languages, absolute, with alternates", () => {
    const entries = sitemap();
    expect(entries).toHaveLength(8);
    for (const e of entries) {
      expect(e.url.startsWith(siteUrl().origin + "/")).toBe(true);
      expect(Object.keys(e.alternates?.languages ?? {}).sort()).toEqual(["ar", "en", "x-default"]);
      for (const u of Object.values(e.alternates!.languages!)) expect(u).toMatch(/^https?:\/\//);
    }
    expect(entries.map((e) => e.url)).toContain(`${siteUrl().origin}/en/teachers`);
    expect(entries.map((e) => e.url)).toContain(`${siteUrl().origin}/ar`);
  });
});
