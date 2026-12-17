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

/** `sent`: the messages handed to WhatsApp in the slice. */
export type Slice = { end: SliceEnd; sent: number };

/** The pause before the next slice, and how many pauses there were since a message was sent. */
export type Move = { pauseMs: number; quiet: number };

const SECOND = 1_000;
const MINUTE = 60 * SECOND;
export const NEXT_BATCH_PAUSE_MS = 4 * SECOND;
const LONG_PAUSE_MS = 30 * SECOND;
const FAILURE_PAUSE_MS = 5 * SECOND;
/** This many failures in a row are tried again quickly: a lost connection is often gone by then. */
const QUICK_FAILURES = 2;

/**
 * 30 s for the first 15 minutes (as long as a result is waited for), 5 min for the next hour, then 15 min. Sleeping costs no
 * function time, so waiting for results and outages never end a run. A message with no result
 * is given up by the worker by then, and that ends the wait.
 */
function growingPause(quiet: number): number {
  if (quiet <= 30) return LONG_PAUSE_MS;
  if (quiet <= 42) return 5 * MINUTE;
  return 15 * MINUTE;
}

/** What the run does after a slice: pause and go again, or stop (null). */
export function nextMove(slice: Slice, quiet: number): Move | null {
  const more = slice.sent > 0 ? 1 : quiet + 1;
  switch (slice.end) {
    case "done":
      return null;
    case "more":
      return { pauseMs: NEXT_BATCH_PAUSE_MS, quiet: 0 };
    case "busy":
      return { pauseMs: LONG_PAUSE_MS, quiet };
    case "waiting":
    case "backoff":
      return { pauseMs: growingPause(more), quiet: more };
    case "failed":
      return { pauseMs: more <= QUICK_FAILURES ? FAILURE_PAUSE_MS : growingPause(more), quiet: more };
  }
}
