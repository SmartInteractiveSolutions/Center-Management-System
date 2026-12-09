import { describe, expect, it } from "vitest";
import { localName } from "@/i18n/local-name";

describe("localName", () => {
  it("falls back to the Arabic name when the English one is blank", () => {
    expect(localName({ name: "رياضيات", nameEn: "  " }, "en")).toBe("رياضيات");
    expect(localName({ name: "رياضيات", nameEn: null }, "en")).toBe("رياضيات");
    expect(localName({ name: "رياضيات" }, "en")).toBe("رياضيات");
  });

  it("uses the trimmed English name in English", () => {
    expect(localName({ name: "رياضيات", nameEn: "Math" }, "en")).toBe("Math");
    expect(localName({ name: "رياضيات", nameEn: "  Math " }, "en")).toBe("Math");
  });

  it("always uses the Arabic name in Arabic", () => {
    expect(localName({ name: "رياضيات", nameEn: "Math" }, "ar")).toBe("رياضيات");
  });
});
