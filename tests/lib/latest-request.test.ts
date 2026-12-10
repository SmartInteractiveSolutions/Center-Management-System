import { describe, expect, it } from "vitest";
import { createLatest, settledAction } from "@/lib/latest-request";

const later = <T>(value: T, ms: number) => new Promise<T>((r) => setTimeout(() => r(value), ms));

describe("createLatest", () => {
  it("a slow first answer is not current once a newer call has started", async () => {
    const latest = createLatest();
    const slow = latest(() => later("first scan", 30));
    const fast = latest(() => later("second scan", 1));
    expect(await fast).toEqual({ current: true, value: "second scan" });
    expect(await slow).toEqual({ current: false, value: "first scan" });
  });

  it("the only call in flight is current", async () => {
    const latest = createLatest();
    expect(await latest(async () => 1)).toEqual({ current: true, value: 1 });
    expect(await latest(async () => 2)).toEqual({ current: true, value: 2 });
  });
});

describe("settledAction", () => {
  it("passes a result through, and turns a throw (offline) into the generic error", async () => {
    expect(await settledAction(async () => ({ ok: true as const, data: 5 }))).toEqual({ ok: true, data: 5 });
    expect(await settledAction(async () => Promise.reject(new TypeError("Failed to fetch")))).toEqual({
      ok: false,
      error: { code: "unknown" },
    });
  });
});
