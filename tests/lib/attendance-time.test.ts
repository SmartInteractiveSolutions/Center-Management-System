import { describe, expect, it } from "vitest";
import { cairoSecondsOfDay, isOnNow, scanStatus, timeToSeconds } from "@/lib/attendance/time";

/** A Cairo wall-clock time on a December day (UTC+2) as a UTC instant. */
const cairo = (hms: string) => new Date(`2026-12-14T${hms}+02:00`);

describe("attendance time rules", () => {
  it("reads Cairo seconds of day and both time forms", () => {
    expect(cairoSecondsOfDay(cairo("16:15:01"))).toBe(16 * 3600 + 15 * 60 + 1);
    expect(cairoSecondsOfDay(cairo("00:00:00"))).toBe(0);
    expect(timeToSeconds("16:00")).toBe(57600);
    expect(timeToSeconds("16:00:30")).toBe(57630);
  });

  it("scanStatus: exactly 15:00 after start is present, one second more is late", () => {
    expect(scanStatus("16:00:00", cairo("16:15:00"))).toBe("present");
    expect(scanStatus("16:00:00", cairo("16:15:01"))).toBe("late");
    expect(scanStatus("16:00:00", cairo("15:50:00"))).toBe("present");
  });

  it("isOnNow is inclusive at both ends", () => {
    const g = { startTime: "16:00:00", endTime: "18:00:00" };
    expect(isOnNow(g, cairo("15:30:00"))).toBe(true);
    expect(isOnNow(g, cairo("18:00:00"))).toBe(true);
    expect(isOnNow(g, cairo("15:29:59"))).toBe(false);
    expect(isOnNow(g, cairo("18:00:01"))).toBe(false);
  });
});
