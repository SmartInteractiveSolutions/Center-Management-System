import { describe, expect, it } from "vitest";
import { nextMove, type SliceEnd } from "@/server/campaigns/send-policy";

const SEC = 1_000;
const MIN = 60 * SEC;
const HOUR = 60 * MIN;

/** The pauses a run takes when every slice ends the same way, having sent `sent` messages. */
function pauses(end: Exclude<SliceEnd, "done">, n: number, sent = 0): number[] {
  const out: number[] = [];
  let quiet = 0;
  while (out.length < n) {
    const move = nextMove({ end, sent }, quiet)!;
    out.push(move.pauseMs);
    quiet = move.quiet;
  }
  return out;
}

const GROWING = [...Array(30).fill(30 * SEC), ...Array(12).fill(5 * MIN), ...Array(8).fill(15 * MIN)];

describe("nextMove", () => {
  it("stops only when nothing is left", () => {
    expect(nextMove({ end: "done", sent: 3 }, 0)).toBeNull();
    for (const end of ["more", "backoff", "waiting", "busy", "failed"] as const) {
      expect(nextMove({ end, sent: 0 }, 500), end).not.toBeNull();
    }
  });

  it("carries on after 4 s with more to send", () => {
    expect(nextMove({ end: "more", sent: 20 }, 40)).toEqual({ pauseMs: 4 * SEC, quiet: 0 });
  });

  it("looks again after 30 s when another sender held the branch, without counting it", () => {
    expect(nextMove({ end: "busy", sent: 0 }, 3)).toEqual({ pauseMs: 30 * SEC, quiet: 3 });
  });

  it("waits for results with growing pauses: 30 s for 15 minutes, 5 min for an hour, then 15 min", () => {
    expect(pauses("waiting", 50)).toEqual(GROWING);
  });

  it("looks at most about 135 times in a day", () => {
    let spent = 0;
    const rounds = pauses("waiting", 500).findIndex((ms) => (spent += ms) >= 24 * HOUR) + 1;
    expect(rounds).toBeGreaterThan(100);
    expect(rounds).toBeLessThanOrEqual(135);
  });

  it("backs off 30 s each time while messages still get through, longer when none do", () => {
    expect(pauses("backoff", 40, 5)).toEqual(Array(40).fill(30 * SEC));
    expect(pauses("backoff", 50)).toEqual(GROWING);
  });

  it("after a failure tries again in 5 s, twice, then with the growing pauses: an outage never ends a run", () => {
    expect(pauses("failed", 50)).toEqual([5 * SEC, 5 * SEC, ...GROWING.slice(2)]);
  });

  it("a slice that sent something before failing starts the count again", () => {
    expect(nextMove({ end: "failed", sent: 4 }, 30)).toEqual({ pauseMs: 5 * SEC, quiet: 1 });
  });
});
