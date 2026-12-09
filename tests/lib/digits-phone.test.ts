import { describe, expect, it } from "vitest";
import { parseWholeNumber, toWesternDigits } from "@/lib/digits";
import { normalizeEgyptianMobile } from "@/lib/phone";

describe("digits and phone", () => {
  it("converts Arabic-Indic and Persian digits", () => {
    expect(toWesternDigits("۱۲۳")).toBe("123");
    expect(toWesternDigits("٠١٢٣٤٥٦٧٨٩")).toBe("0123456789");
  });
  it("normalizes Egyptian mobiles", () => {
    expect(normalizeEgyptianMobile("٠١٠١٢٣٤٥٦٧٨")).toBe("01012345678");
    expect(normalizeEgyptianMobile("+20 101 234 5678")).toBe("01012345678");
    expect(normalizeEgyptianMobile("0020-1012345678")).toBe("01012345678");
    expect(normalizeEgyptianMobile("(010) 1234-5678")).toBe("01012345678");
    expect(normalizeEgyptianMobile("0101234567")).toBeNull();
    expect(normalizeEgyptianMobile("01312345678")).toBeNull();
  });
  it("parses whole numbers", () => {
    expect(parseWholeNumber("٣٠")).toBe(30);
    expect(parseWholeNumber("3.5")).toBeNull();
    expect(parseWholeNumber("")).toBeNull();
    expect(parseWholeNumber("1234567")).toBeNull();
  });
});
