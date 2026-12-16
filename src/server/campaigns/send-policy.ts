/**
 * When a branch's campaign run sends again (the rules behind `src/workflows/send-campaigns.ts`).
 * Pure: the workflow replays it, so it reads no clock and no database.
 */

/** How one slice of sending ended. */
export type SliceEnd =
  /** Nothing left for the branch (or it has no connection, or is deleted). */
  | "done"
  /** More to send now. */
  | "more"
  /** WhatsApp rate-limited or was unreachable. */
  | "backoff"
  /** Only results to wait for. */
  | "waiting"
  /** Another sender held the branch's lease. */
  | "busy"
  /** A batch threw (already logged). */
  | "failed";

/** `worked`: at least one batch held the branch and finished. */
export type Slice = { end: SliceEnd; worked: boolean };

/** Failing slices in a row, and looks in a row that had only results to wait for. */
export type Counters = { failures: number; waits: number };

export const FRESH: Counters = { failures: 0, waits: 0 };

export type Move = { pauseMs: number; counters: Counters } | { stop: "done" | "failing" };

const SECOND = 1_000;
const MINUTE = 60 * SECOND;
export const NEXT_BATCH_PAUSE_MS = 4 * SECOND;
const LONG_PAUSE_MS = 30 * SECOND;
const FAILURE_PAUSE_MS = 5 * SECOND;
const MAX_FAILURES = 3;

/**
 * The pause before look number `waits` (from 1): 30 s for the first 10 minutes, 5 min for the
 * next hour, then 15 min. It never gives up here: a message with no result is failed by the
 * worker after 24 h, and that ends the run.
 */
function waitingPause(waits: number): number {
  if (waits <= 20) return LONG_PAUSE_MS;
  if (waits <= 32) return 5 * MINUTE;
  return 15 * MINUTE;
}

/** What the run does after a slice: pause and go again, or stop. */
export function nextMove(slice: Slice, counters: Counters): Move {
  switch (slice.end) {
    case "done":
      return { stop: "done" };
    case "more":
      return { pauseMs: NEXT_BATCH_PAUSE_MS, counters: FRESH };
    case "backoff":
      return { pauseMs: LONG_PAUSE_MS, counters: FRESH };
    case "busy":
      return { pauseMs: LONG_PAUSE_MS, counters };
    case "waiting": {
      const waits = counters.waits + 1;
      return { pauseMs: waitingPause(waits), counters: { failures: 0, waits } };
    }
    case "failed": {
      const failures = (slice.worked ? 0 : counters.failures) + 1;
      if (failures >= MAX_FAILURES) return { stop: "failing" };
      return { pauseMs: FAILURE_PAUSE_MS, counters: { failures, waits: 0 } };
    }
  }
}
