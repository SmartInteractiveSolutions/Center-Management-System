import { describe, expect, it } from "vitest";
import { addPeriods, isPeriod, periodBounds, periodDueDate, periodOf } from "@/lib/payments/period";

describe("payment periods", () => {
  it("takes the period of a date", () => {
    expect(periodOf("2026-12-14")).toBe("2026-12");
    expect(periodOf("2027-01-01")).toBe("2027-01");
  });

  it("gives the first and last day of a month", () => {
    expect(periodBounds("2026-02")).toEqual({ first: "2026-02-01", last: "2026-02-28" });
    expect(periodBounds("2028-02")).toEqual({ first: "2028-02-01", last: "2028-02-29" });
    expect(periodBounds("2026-12")).toEqual({ first: "2026-12-01", last: "2026-12-31" });
    expect(periodBounds("2026-04").last).toBe("2026-04-30");
  });

  it("uses the 1st as the due date", () => {
    expect(periodDueDate("2026-12")).toBe("2026-12-01");
  });

  it("adds and subtracts months across years", () => {
    expect(addPeriods("2026-12", 1)).toBe("2027-01");
    expect(addPeriods("2027-01", -1)).toBe("2026-12");
    expect(addPeriods("2026-12", 0)).toBe("2026-12");
    expect(addPeriods("2026-01", 25)).toBe("2028-02");
    expect(addPeriods("2026-01", -13)).toBe("2024-12");
  });

  it("recognises a period", () => {
    expect(isPeriod("2026-12")).toBe(true);
    expect(isPeriod("2026-01")).toBe(true);
    expect(isPeriod("2026-13")).toBe(false);
    expect(isPeriod("2026-00")).toBe(false);
    expect(isPeriod("2026-1")).toBe(false);
    expect(isPeriod("2026-12-01")).toBe(false);
    expect(isPeriod("")).toBe(false);
  });
});
