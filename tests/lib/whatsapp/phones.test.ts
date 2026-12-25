import { describe, expect, it } from "vitest";
import { sendingEstimate } from "@/lib/whatsapp/phones";

const phone = { block: null, perDay: 100, perMinute: 4, fromMinute: 540, toMinute: 1260 };

describe("sendingEstimate", () => {
  it("adds the phones' daily limits, and rounds the days up", () => {
    expect(sendingEstimate([phone], 100, 1)).toEqual({ perDay: 100, days: 1 });
    expect(sendingEstimate([phone], 101, 1)).toEqual({ perDay: 100, days: 2 });
    expect(sendingEstimate([phone, { ...phone, perDay: 50 }], 300, 1)).toEqual({ perDay: 150, days: 2 });
  });

  it("a number's messages go on the same day, so what is left over isn't used", () => {
    expect(sendingEstimate([phone], 66, 3)).toEqual({ perDay: 100, days: 2 }); // 33 numbers a day
    expect(sendingEstimate([phone], 67, 3)).toEqual({ perDay: 100, days: 3 });
  });

  it("short hours at a slow speed send less than the limit", () => {
    expect(sendingEstimate([{ ...phone, fromMinute: 600, toMinute: 610 }], 80, 1)).toEqual({ perDay: 40, days: 2 });
  });

  it("counts a phone held back for the moment, not one that is off, stopped or unlinked", () => {
    for (const block of ["dayLimit", "hours", "computerOff", "offline"] as const) {
      expect(sendingEstimate([{ ...phone, block }], 1, 1), block).toEqual({ perDay: 100, days: 1 });
    }
    for (const block of ["unlinked", "stopped", "off"] as const) expect(sendingEstimate([{ ...phone, block }], 1, 1), block).toBeNull();
    expect(sendingEstimate([], 5, 1)).toBeNull();
    expect(sendingEstimate([phone], 0, 1)).toBeNull();
  });
});
