import { createHook, sleep } from "workflow";
import { start } from "workflow/api";
import { HookConflictError } from "workflow/errors";
import { db } from "@/db/client";
import { nextMove, type Slice } from "@/server/campaigns/send-policy";
import { runSendSlice } from "@/server/campaigns/send-slice";
import { branchesWithWork, hasUnsentWork } from "@/server/campaigns/worker";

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

/** How long the run waits before it tries its very last step again. */
const LAST_LOOK_PAUSE_MS = 5 * 60_000;

/**
 * After this many slices the run hands over to a fresh one: a run stays on the version of the app
 * it started on, and its history grows with every step.
 */
const MAX_SLICES = 60;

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

/** Whether the branch has anything left to do, results to wait for included. */
async function workLeft(centerId: string): Promise<boolean> {
  "use step";
  return (await branchesWithWork(db, centerId)).some((b) => b.connected);
}

export async function sendCampaigns(centerId: string): Promise<void> {
  "use workflow";
  const token = senderToken(centerId);
  const wakes = createHook<Record<string, never>>({ token });
  const nextWake = () => wakes.then(() => "woken" as const);
  let wake = nextWake();
  /** Pauses since a message was sent: they grow with it. */
  let quiet = 0;
  let handOver = false;

  for (let slices = 1; ; slices++) {
    let slice: Slice;
    try {
      slice = await sendSlice(centerId);
    } catch {
      // The step's function died on every try (what the slice itself throws is caught in it).
      slice = { end: "failed", sent: 0 };
    }
    const move = nextMove(slice, quiet);
    if (!move) break;
    quiet = move.quiet;
    if (slices >= MAX_SLICES) {
      handOver = true;
      break;
    }
    // A campaign started meanwhile (during the slice too) ends the pause at once.
    if ((await Promise.race([wake, sleep(move.pauseMs)])) === "woken") {
      wake = nextWake();
      quiet = 0;
    }
  }

  // A campaign may have started after the last slice looked. Once the token is free its own
  // wake-up starts a new run; one that came before that is found by this last look.
  wakes.dispose();
  for (;;) {
    try {
      if (!(await (handOver ? workLeft(centerId) : unsentWork(centerId)))) return;
      try {
        await start(sendCampaigns, [centerId], { hook: { token }, deploymentId: "latest" });
      } catch (err) {
        if (HookConflictError.is(err)) return;
        await start(sendCampaigns, [centerId], { hook: { token } }); // on this version, then
      }
      return;
    } catch (err) {
      if (HookConflictError.is(err)) return; // it has its run already
      await sleep(LAST_LOOK_PAUSE_MS); // an outage: that campaign must not be lost
    }
  }
}
