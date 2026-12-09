import { describe, expect, it } from "vitest";
import { resolveLocaleRedirect } from "@/i18n/routing";

describe("resolveLocaleRedirect", () => {
  it("leaves paths that already carry a locale alone", () => {
    expect(resolveLocaleRedirect("/ar/admin", undefined)).toBeNull();
    expect(resolveLocaleRedirect("/en", "ar")).toBeNull();
    expect(resolveLocaleRedirect("/ar", undefined)).toBeNull();
    expect(resolveLocaleRedirect("/en/login", "en")).toBeNull();
  });

  it("prefixes the cookie's locale, or Arabic when there is none", () => {
    expect(resolveLocaleRedirect("/", undefined)).toBe("/ar");
    expect(resolveLocaleRedirect("/", "en")).toBe("/en");
    expect(resolveLocaleRedirect("/admin/students", "en")).toBe("/en/admin/students");
    expect(resolveLocaleRedirect("/login", undefined)).toBe("/ar/login");
  });

  it("treats a bad cookie as no cookie", () => {
    expect(resolveLocaleRedirect("/admin", "fr")).toBe("/ar/admin");
    for (const bad of ["", "ar;", "../en", "EN", "en-US"])
      expect(resolveLocaleRedirect("/admin", bad)).toBe("/ar/admin");
  });

  it("never mistakes a look-alike segment for a locale", () => {
    expect(resolveLocaleRedirect("/AR/admin", undefined)).toBe("/ar/AR/admin");
    expect(resolveLocaleRedirect("/english", "en")).toBe("/en/english");
    expect(resolveLocaleRedirect("/ar-EG", undefined)).toBe("/ar/ar-EG");
    expect(resolveLocaleRedirect("/arabic/x", "en")).toBe("/en/arabic/x");
  });
});
