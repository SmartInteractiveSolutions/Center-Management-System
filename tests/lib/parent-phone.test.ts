import { describe, expect, it } from "vitest";
import { normalizeParentPhone } from "@/lib/parent-phone";

describe("normalizeParentPhone", () => {
  it.each(["+20 10 1234 5678", "٠١٠١٢٣٤٥٦٧٨", "010-1234-5678", "0020 10 1234 5678", "(010) 1234 5678"])(
    "reads %j as an Egyptian mobile",
    (raw) => {
      expect(normalizeParentPhone(raw)).toEqual({ digits: "01012345678", egyptian: true });
    },
  );

  it("accepts a foreign number as non-Egyptian", () => {
    expect(normalizeParentPhone("0034612345678")).toEqual({ digits: "0034612345678", egyptian: false });
  });

  it("reads a foreign number written with a plus", () => {
    expect(normalizeParentPhone("+34 612 345 678")).toEqual({ digits: "0034612345678", egyptian: false });
  });

  it.each(["1234567", "", "abc", "1234567890123456"])("rejects %j", (raw) => {
    expect(normalizeParentPhone(raw)).toBeNull();
  });
});
