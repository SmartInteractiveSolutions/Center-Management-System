import { describe, expect, it } from "vitest";
import { formatMoneyPiasters, parseMoneyToPiasters } from "@/lib/money";

describe("money", () => {
  it("parses to integer piasters", () => {
    expect(parseMoneyToPiasters("60")).toBe(6000);
    expect(parseMoneyToPiasters("٦٠")).toBe(6000);
    expect(parseMoneyToPiasters("60.5")).toBe(6050);
    expect(parseMoneyToPiasters("0.29")).toBe(29);
    expect(parseMoneyToPiasters("-1")).toBeNull();
    expect(parseMoneyToPiasters("1.234")).toBeNull();
    expect(parseMoneyToPiasters("")).toBeNull();
  });
  it("formats piasters", () => {
    expect(formatMoneyPiasters(125000, "ar")).toBe("1,250 ج.م");
    expect(formatMoneyPiasters(125000, "en")).toBe("EGP 1,250");
    expect(formatMoneyPiasters(6050, "en")).toBe("EGP 60.50");
    expect(formatMoneyPiasters(29, "ar")).toBe("0.29 ج.م");
  });
});
