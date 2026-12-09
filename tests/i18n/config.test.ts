import { describe, expect, it } from "vitest";
import { dirOf, isLocale, localizePath, switchLocalePath } from "@/i18n/config";

describe("locale config", () => {
  it("accepts only exact locales", () => {
    for (const ok of ["ar", "en"]) expect(isLocale(ok)).toBe(true);
    for (const bad of ["AR", "En", "fr", "", "ar;", "../en", "ar-EG", "english", undefined, null, 1])
      expect(isLocale(bad)).toBe(false);
  });
  it("maps direction", () => {
    expect(dirOf("ar")).toBe("rtl");
    expect(dirOf("en")).toBe("ltr");
  });
  it("localizes paths", () => {
    expect(localizePath("ar", "/")).toBe("/ar");
    expect(localizePath("en", "/admin")).toBe("/en/admin");
    expect(localizePath("en", "/admin?x=1")).toBe("/en/admin?x=1");
    expect(localizePath("en", "/?x=1")).toBe("/en?x=1");
    expect(localizePath("en", "/#x")).toBe("/en#x");
  });
  it("switches the locale of a path", () => {
    expect(switchLocalePath("/ar/admin/students?q=1", "en")).toBe("/en/admin/students?q=1");
    expect(switchLocalePath("/en", "ar")).toBe("/ar");
    expect(switchLocalePath("/en/login", "en")).toBe("/en/login");
    expect(switchLocalePath("/ar?x=1", "en")).toBe("/en?x=1");
    expect(switchLocalePath("/ar#x", "en")).toBe("/en#x");
    expect(switchLocalePath("/arabic", "en")).toBe("/en/arabic");
    expect(switchLocalePath("/admin", "en")).toBe("/en/admin");
    for (const evil of ["//evil.com", "https://x.y/ar", "", "admin", "/\\evil"])
      expect(switchLocalePath(evil, "en")).toBe("/en");
  });
  it("keeps a doubled slash after the locale on-site", () => {
    expect(switchLocalePath("/ar//evil.com", "en")).toBe("/en//evil.com");
  });
  it("collapses a path with any control character to the locale root", () => {
    for (const evil of ["/ar/admin\n", "/ar\t/x", "/\r/evil.com", "/ar/a\u0000b", "/en/x\u007f", "/\u001fadmin"])
      expect(switchLocalePath(evil, "en")).toBe("/en");
  });
});
