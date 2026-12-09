import { describe, expect, it } from "vitest";
import { isCurrent } from "@/components/site/SiteNavLinks";

describe("isCurrent (the website nav's aria-current)", () => {
  it("matches home only on the home page itself", () => {
    expect(isCurrent("/en", "/en", true)).toBe(true);
    expect(isCurrent("/en/branches", "/en", true)).toBe(false);
    expect(isCurrent("/en/x", "/en", true)).toBe(false);
  });

  it("matches a section on its page and its sub-pages", () => {
    expect(isCurrent("/en/branches", "/en/branches", false)).toBe(true);
    expect(isCurrent("/en/branches/x", "/en/branches", false)).toBe(true);
  });

  it("doesn't match another page that only shares a prefix", () => {
    expect(isCurrent("/en", "/en/branches", false)).toBe(false);
    expect(isCurrent("/en/branchesx", "/en/branches", false)).toBe(false);
    expect(isCurrent("/ar/branches", "/en/branches", false)).toBe(false);
  });
});
