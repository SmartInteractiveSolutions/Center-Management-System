import { createHook, sleep } from "workflow";
import { start } from "workflow/api";
import { HookConflictError } from "workflow/errors";
import { db } from "@/db/client";
import { FRESH, nextMove, type Slice } from "@/server/campaigns/send-policy";
import { runSendSlice } from "@/server/campaigns/send-slice";
import { hasUnsentWork } from "@/server/campaigns/worker";

/**
 * A branch's campaign sender, as a Vercel Workflow: it sends slice after slice and sleeps
 * between them (sleeping uses no function time) until nothing is left, with no page open and no
 * function calling itself. `kickWorker` starts it; don't call it directly.
 *
 * One run per branch: a run holds its branch's token from its start to its end, and a second
 * `start` with that token is refused. The branch's lease in the database is the last guard.
 *
 * A step may run again if its function died midway. That never sends a message twice: the
 * worker claims each number before its send, and a claim left behind is failed for a person to
 * check, never resent.
 */

/** The token a branch's run holds; starting a campaign wakes the run through it. */
export const senderToken = (centerId: string): string => `campaigns:${centerId}`;

async function sendSlice(centerId: string): Promise<Slice> {
  "use step";
  return runSendSlice(db, centerId);
}

async function unsentWork(centerId: string): Promise<boolean> {
  "use step";
  return hasUnsentWork(db, centerId);
}

export async function sendCampaigns(centerId: string): Promise<void> {
  "use workflow";
  const token = senderToken(centerId);
  const wakes = createHook<Record<string, never>>({ token });
  const nextWake = () => wakes.then(() => "woken" as const);
  let wake = nextWake();
  let counters = FRESH;

  for (;;) {
    let slice: Slice;
    try {
      slice = await sendSlice(centerId);
    } catch {
      // The step's function died on every try (what the slice itself throws is caught in it).
      slice = { end: "failed", worked: false };
    }
    const move = nextMove(slice, counters);
    // WhatsApp or the database is in trouble: the open page or the nightly job starts again.
    if ("stop" in move && move.stop === "failing") return;
    if ("stop" in move) break;
    counters = move.counters;
    // A campaign started meanwhile (during the slice too) ends the pause at once.
    if ((await Promise.race([wake, sleep(move.pauseMs)])) === "woken") {
      wake = nextWake();
      counters = FRESH;
    }
  }

  // A campaign may have started after the last slice looked. Once the token is free its own
  // wake-up starts a new run; one that came before that is found by this last look.
  wakes.dispose();
  if (!(await unsentWork(centerId))) return;
  try {
    await start(sendCampaigns, [centerId], { hook: { token } });
  } catch (err) {
    if (!HookConflictError.is(err)) throw err; // else: it has its run already
  }
}
