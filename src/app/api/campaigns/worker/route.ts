import { after } from "next/server";
import { db } from "@/db/client";
import { isUuid } from "@/lib/uuid";
import { isCronAuthorized } from "@/server/branches/deletion";
import { purgeFinishedMedia } from "@/server/campaigns/media-cleanup";
import { BATCH_BUDGET_MS, KICK_WAIT_MS, kickWorker, runWorkerBatch, type KickRound } from "@/server/campaigns/worker";
import { logServerError } from "@/server/log";

/**
 * The campaign worker, behind the cron secret: `{ centerId, failures?, queuedRounds? }`. It
 * answers 202 at once and runs one paced batch for the branch after the response. While work
 * remains, and this run held the branch's lease, it wakes itself again after a pause, so sending
 * carries on with the page closed:
 * - more to send → after 4 s;
 * - WhatsApp rate-limited or down → after 30 s;
 * - only results to wait for → after 30 s, at most 20 rounds in a row;
 * - the batch threw → after 5 s, at most 3 failing rounds in a row.
 * Everything, the pause and the wake-up included, ends within 46 s of the request (the batch
 * within 38 s): a pause that doesn't fit is shortened to what is left, down to 2 s. Only when
 * not even 2 s fit is the wake-up skipped, and the page's nudge or the daily cron picks the
 * branch up again.
 */

export const maxDuration = 60;

const ROUND_LIMIT_MS = 46_000;
const NEXT_BATCH_PAUSE_MS = 4_000;
const BACKOFF_PAUSE_MS = 30_000;
const QUEUED_PAUSE_MS = 30_000;
const FAILURE_PAUSE_MS = 5_000;
/** The shortest pause before a wake-up. */
const MIN_PAUSE_MS = 2_000;
const MAX_QUEUED_ROUNDS = 20;
const MAX_FAILING_ROUNDS = 3;

const NO_STORE = { "Cache-Control": "no-store" };

/** A round counter from the body: a whole number 0–100, or 0. */
function counter(v: unknown): number {
  return typeof v === "number" && Number.isInteger(v) && v >= 0 && v <= 100 ? v : 0;
}

async function runRound(centerId: string, startedAt: number, round: Required<KickRound>): Promise<void> {
  const elapsed = () => Date.now() - startedAt;
  let next: { pause: number; round: KickRound } | null = null;
  try {
    const r = await runWorkerBatch(db, centerId, { budgetMs: Math.max(0, BATCH_BUDGET_MS - elapsed()) });
    if (r.leased && r.more) {
      if (r.backoff) {
        next = { pause: BACKOFF_PAUSE_MS, round: {} };
      } else if (r.onlyQueued) {
        const queuedRounds = round.queuedRounds + 1;
        if (queuedRounds <= MAX_QUEUED_ROUNDS) next = { pause: QUEUED_PAUSE_MS, round: { queuedRounds } };
      } else {
        next = { pause: NEXT_BATCH_PAUSE_MS, round: {} };
      }
    }
    // A campaign that just finished no longer needs its files.
    if (r.leased) await purgeFinishedMedia(db, centerId);
  } catch (err) {
    logServerError("campaign worker", err);
    const failures = round.failures + 1;
    if (failures >= MAX_FAILING_ROUNDS) {
      logServerError("campaign worker", new Error(`stopped after ${failures} failing rounds in a row`));
      return;
    }
    next = { pause: FAILURE_PAUSE_MS, round: { failures } };
  }
  if (!next) return;
  const pause = Math.min(next.pause, ROUND_LIMIT_MS - KICK_WAIT_MS - elapsed());
  if (pause < MIN_PAUSE_MS) return;
  await new Promise((resolve) => setTimeout(resolve, pause));
  await kickWorker(centerId, next.round);
}

export async function POST(request: Request): Promise<Response> {
  const startedAt = Date.now();
  if (!isCronAuthorized(request.headers.get("authorization"), process.env.CRON_SECRET)) {
    return new Response(null, { status: 401, headers: NO_STORE });
  }
  let body: Record<string, unknown> | null = null;
  try {
    const parsed: unknown = await request.json();
    if (typeof parsed === "object" && parsed !== null) body = parsed as Record<string, unknown>;
  } catch {
    body = null;
  }
  const centerId = body?.centerId;
  if (!isUuid(centerId)) return Response.json({ error: "invalid" }, { status: 400, headers: NO_STORE });
  const round = { failures: counter(body?.failures), queuedRounds: counter(body?.queuedRounds) };
  after(() => runRound(centerId, startedAt, round));
  return Response.json({ accepted: true }, { status: 202, headers: NO_STORE });
}
