import { describe, expect, it } from "vitest";
import { retiredCardCode } from "@/lib/retired-card";

const cards = [
  { code: "M-000120", status: "retired" },
  { code: "M-000124", status: "active" },
];

describe("retiredCardCode", () => {
  it("accepts any form of a retired card of the student, as the canonical code", () => {
    expect(retiredCardCode(cards, "M-000120")).toBe("M-000120");
    expect(retiredCardCode(cards, "m000120")).toBe("M-000120");
    expect(retiredCardCode(cards, ["M-000120", "x"])).toBe("M-000120");
  });

  it("ignores a code that is active, someone else's, malformed or missing", () => {
    expect(retiredCardCode(cards, "M-000124")).toBeUndefined();
    expect(retiredCardCode(cards, "M-000999")).toBeUndefined();
    expect(retiredCardCode(cards, "nonsense")).toBeUndefined();
    expect(retiredCardCode(cards, undefined)).toBeUndefined();
  });
});
