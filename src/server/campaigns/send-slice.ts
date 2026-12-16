import "server-only";
import type { Db } from "@/db/types";
import { logServerError } from "../log";
import { purgeFinishedMedia } from "./media-cleanup";
import { NEXT_BATCH_PAUSE_MS, type Slice } from "./send-policy";
import { BATCH_BUDGET_MS, runWorkerBatch } from "./worker";

/**
 * A slice ends by this long after it starts. It is one workflow step, and Vercel starts a step
 * in a function's first minute, of 300 s: it is sure of 240 s.
 */
const SLICE_LIMIT_MS = 200_000;
/** A batch may run over its budget by about this much (its last call, then the clean-up). */
const BATCH_SLACK_MS = 10_000;

/**
 * Sends paced batches for a branch, one after another, for about 3 minutes. The waits with
 * nothing to send (a backoff, results, a busy branch) are left to the workflow, where waiting
 * costs no function time. Never throws: a failed batch is logged and ends the slice.
 */
export async function runSendSlice(db: Db, centerId: string): Promise<Slice> {
  const startedAt = Date.now();
  let worked = false;
  try {
    for (;;) {
      const r = await runWorkerBatch(db, centerId, { budgetMs: BATCH_BUDGET_MS });
      if (!r.leased) return { end: r.more ? "busy" : "done", worked };
      worked = true;
      // A campaign that just finished no longer needs its files.
      await purgeFinishedMedia(db, centerId);
      if (!r.more) return { end: "done", worked };
      if (r.backoff) return { end: "backoff", worked };
      if (r.onlyQueued) return { end: "waiting", worked };
      const nextEnd = Date.now() - startedAt + NEXT_BATCH_PAUSE_MS + BATCH_BUDGET_MS + BATCH_SLACK_MS;
      if (nextEnd > SLICE_LIMIT_MS) return { end: "more", worked };
      await new Promise((resolve) => setTimeout(resolve, NEXT_BATCH_PAUSE_MS));
    }
  } catch (err) {
    logServerError("campaign worker", err);
    return { end: "failed", worked };
  }
}
