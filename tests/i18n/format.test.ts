import { describe, expect, it } from "vitest";
import { formatDate, formatMoney, formatMonth, formatNumber, formatTime, formatWeekday, formatWeekdays } from "@/i18n/format";
import { interpolate, isolate } from "@/i18n/interpolate";

const d = new Date("2026-12-08T10:00:00Z");

describe("formatting", () => {
  it("dates", () => {
    expect(formatDate(d, "ar")).toBe("8 ديسمبر 2026");
    expect(formatDate(d, "en")).toBe("8 Dec 2026");
  });
  it("money", () => {
    expect(formatMoney(1250, "ar")).toBe("1,250 ج.م");
    expect(formatMoney(1250, "en")).toBe("EGP 1,250");
  });
  it("digits are always 0-9", () => {
    expect(formatNumber(1234567, "ar")).toBe("1,234,567");
    expect(formatDate(d, "ar")).not.toMatch(/[٠-٩]/);
  });
  it("dates use Cairo time", () => {
    expect(formatDate(new Date("2026-12-08T23:30:00Z"), "en")).toBe("9 Dec 2026");
  });
  it("times use 12 hours", () => {
    expect(formatTime("16:30", "ar")).toBe("4:30 م");
    expect(formatTime("09:00:00", "en")).toBe("9:00 am");
    expect(formatTime("12:00", "ar")).toBe("12:00 م");
    expect(formatTime("00:15", "en")).toBe("12:15 am");
    expect(formatTime("00:15", "ar")).toBe("12:15 ص");
  });
  it("weekdays", () => {
    expect(formatWeekday(6, "ar")).toBe("السبت");
    expect(formatWeekday(0, "en")).toBe("Sunday");
    expect(formatWeekdays([0, 6], "ar")).toBe("السبت، الأحد");
    expect(formatWeekdays([0, 6], "en")).toBe("Saturday, Sunday");
    expect(formatWeekdays([5, 1, 6], "en")).toBe("Saturday, Monday, Friday");
  });
  it("months", () => {
    expect(formatMonth("2026-07", "ar")).toBe("يوليو 2026");
    expect(formatMonth("2026-09", "en")).toBe("September 2026");
  });
  it("interpolates", () => {
    expect(interpolate("أهلاً يا {name}", { name: "سارة" })).toBe("أهلاً يا سارة");
    expect(interpolate("{a}/{b}", { a: 32, b: 30 })).toBe("32/30");
    expect(interpolate("{a} {missing}", { a: 1 })).toBe("1 {missing}");
  });

  it("isolates text between U+2068 and U+2069", () => {
    expect(isolate("M-000123")).toBe("\u2068M-000123\u2069");
  });
});
