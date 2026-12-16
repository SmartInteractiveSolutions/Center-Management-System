import { describe, expect, it } from "vitest";
import { cairoDate, cairoDayStart } from "@/lib/cairo-today";

describe("cairoDate", () => {
  it("is the Cairo calendar date, which runs ahead of UTC late in the evening", () => {
    expect(cairoDate(new Date("2026-12-10T12:00:00Z"))).toBe("2026-12-10");
    // 22:30 UTC is 00:30 the next day in Cairo (UTC+2 in winter).
    expect(cairoDate(new Date("2026-12-10T22:30:00Z"))).toBe("2026-12-11");
    expect(cairoDate(new Date("2026-12-31T23:00:00Z"))).toBe("2027-01-01");
  });
});

describe("cairoDayStart", () => {
  it("is Cairo midnight: 22:00 UTC the day before in winter, 21:00 in summer", () => {
    expect(cairoDayStart("2026-12-14").toISOString()).toBe("2026-12-13T22:00:00.000Z");
    expect(cairoDayStart("2027-01-01").toISOString()).toBe("2026-12-31T22:00:00.000Z");
    expect(cairoDayStart("2026-07-01").toISOString()).toBe("2026-06-30T21:00:00.000Z");
  });

  it("round-trips with cairoDate", () => {
    for (const d of ["2026-03-01", "2026-06-15", "2026-10-11", "2026-12-31"]) {
      const start = cairoDayStart(d);
      expect(cairoDate(start)).toBe(d);
      expect(cairoDate(new Date(start.getTime() - 1))).not.toBe(d);
    }
  });
});
