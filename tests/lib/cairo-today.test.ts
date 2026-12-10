import { describe, expect, it } from "vitest";
import { cairoDate } from "@/lib/cairo-today";

describe("cairoDate", () => {
  it("is the Cairo calendar date, which runs ahead of UTC late in the evening", () => {
    expect(cairoDate(new Date("2026-12-10T12:00:00Z"))).toBe("2026-12-10");
    // 22:30 UTC is 00:30 the next day in Cairo (UTC+2 in winter).
    expect(cairoDate(new Date("2026-12-10T22:30:00Z"))).toBe("2026-12-11");
    expect(cairoDate(new Date("2026-12-31T23:00:00Z"))).toBe("2027-01-01");
  });
});
