import { describe, expect, it } from "vitest";
import { isMonth, isPausedIn, monthRangesOverlap, parseTime, slotsOverlap, toMinutes } from "@/lib/schedule";

describe("schedule", () => {
  it("parses times", () => {
    expect(parseTime("٤:٣٠")).toBe("04:30");
    expect(parseTime("16:30")).toBe("16:30");
    expect(parseTime("25:00")).toBeNull();
    expect(parseTime("10:60")).toBeNull();
    expect(parseTime("abc")).toBeNull();
    expect(toMinutes("16:30")).toBe(990);
  });
  it("detects overlapping slots", () => {
    const a = { weekdays: [6], start: "16:00", end: "17:30" };
    expect(slotsOverlap(a, { weekdays: [6], start: "17:30", end: "19:00" })).toBe(false);
    expect(slotsOverlap(a, { weekdays: [6, 1], start: "17:00", end: "18:00" })).toBe(true);
    expect(slotsOverlap(a, { weekdays: [0], start: "16:00", end: "17:30" })).toBe(false);
  });
  it("handles pauses", () => {
    const pauses = [{ fromMonth: "2026-07", toMonth: "2026-08" }];
    expect(isPausedIn(pauses, "2026-08")).toBe(true);
    expect(isPausedIn(pauses, "2026-07")).toBe(true);
    expect(isPausedIn(pauses, "2026-09")).toBe(false);
    expect(isMonth("2026-07")).toBe(true);
    expect(isMonth("2026-13")).toBe(false);
    expect(monthRangesOverlap(pauses[0], { fromMonth: "2026-08", toMonth: "2026-09" })).toBe(true);
    expect(monthRangesOverlap(pauses[0], { fromMonth: "2026-09", toMonth: "2026-09" })).toBe(false);
  });
});
