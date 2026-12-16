import { describe, expect, it } from "vitest";
import { FRESH, nextMove, type Counters, type SliceEnd } from "@/server/campaigns/send-policy";

const SEC = 1_000;
const MIN = 60 * SEC;
const HOUR = 60 * MIN;

const move = (end: SliceEnd, counters: Counters = FRESH, worked = false) => nextMove({ end, worked }, counters);

/** The pauses a run takes when every slice ends the same way, until it stops or `n` are taken. */
function pauses(end: SliceEnd, n: number): number[] {
  const out: number[] = [];
  let counters = FRESH;
  while (out.length < n) {
    const m = move(end, counters);
    if ("stop" in m) break;
    out.push(m.pauseMs);
    counters = m.counters;
  }
  return out;
}

describe("nextMove", () => {
  it("stops when nothing is left", () => {
    expect(move("done")).toEqual({ stop: "done" });
  });

  it("carries on after 4 s with more to send, and after 30 s when WhatsApp is rate-limiting or down", () => {
    const tired = { failures: 2, waits: 40 };
    expect(move("more", tired)).toEqual({ pauseMs: 4 * SEC, counters: FRESH });
    expect(move("backoff", tired)).toEqual({ pauseMs: 30 * SEC, counters: FRESH });
  });

  it("looks again after 30 s when another sender held the branch, without counting it", () => {
    expect(move("busy", { failures: 1, waits: 3 })).toEqual({ pauseMs: 30 * SEC, counters: { failures: 1, waits: 3 } });
  });

  it("waits for results with growing pauses: 30 s for 10 minutes, 5 min for an hour, then 15 min", () => {
    const p = pauses("waiting", 40);
    expect(p.slice(0, 20)).toEqual(Array(20).fill(30 * SEC));
    expect(p.slice(20, 32)).toEqual(Array(12).fill(5 * MIN));
    expect(p.slice(32)).toEqual(Array(8).fill(15 * MIN));
  });

  it("never gives up on results by itself, and looks at most about 125 times in a day", () => {
    const p = pauses("waiting", 500);
    expect(p).toHaveLength(500);
    let spent = 0;
    const rounds = p.findIndex((ms) => (spent += ms) >= 24 * HOUR) + 1;
    expect(rounds).toBeGreaterThan(100);
    expect(rounds).toBeLessThanOrEqual(125);
  });

  it("after a failure tries again in 5 s, and stops at the third in a row", () => {
    expect(pauses("failed", 10)).toEqual([5 * SEC, 5 * SEC]);
    expect(move("failed", { failures: 2, waits: 0 })).toEqual({ stop: "failing" });
  });

  it("a slice that did some work before failing starts the count again", () => {
    expect(move("failed", { failures: 2, waits: 0 }, true)).toEqual({
      pauseMs: 5 * SEC,
      counters: { failures: 1, waits: 0 },
    });
  });
});
