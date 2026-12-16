import { after } from "next/server";
import { db } from "@/db/client";
import { isUuid } from "@/lib/uuid";
import { isCronAuthorized } from "@/server/branches/deletion";
import { purgeFinishedMedia } from "@/server/campaigns/media-cleanup";
import { BATCH_BUDGET_MS, KICK_WAIT_MS, kickWorker, runWorkerBatch, type KickRound } from "@/server/campaigns/worker";
import { logServerError } from "@/server/log";

/**
 * The campaign worker, behind the cron secret: `{ centerId, failures?, queuedRounds? }`. It
 * answers 202 at once, then sends paced batches for the branch one after another, for up to 285 s
 * (a function may run 300 s). Between batches, while work remains and the batch held the branch's
 * lease, it pauses:
 * - more to send → 4 s;
 * - WhatsApp rate-limited or down → 30 s;
 * - only results to wait for → 30 s, at most 20 rounds in a row;
 * - the batch threw → 5 s, at most 3 failing rounds in a row.
 * When another full batch no longer fits, it wakes a new run of itself instead and ends. Vercel
 * refuses a function that keeps calling itself (508) after a few such wake-ups, so they must stay
 * few; past that, the open campaign page's nudge or the daily cron picks the branch up again.
 */

export const maxDuration = 300;

const RUN_LIMIT_MS = 285_000;
const NEXT_BATCH_PAUSE_MS = 4_000;
const BACKOFF_PAUSE_MS = 30_000;
const QUEUED_PAUSE_MS = 30_000;
const FAILURE_PAUSE_MS = 5_000;
const MAX_QUEUED_ROUNDS = 20;
const MAX_FAILING_ROUNDS = 3;
/** A batch may run over its budget by about this much (its last call, then the clean-up). */
const BATCH_SLACK_MS = 10_000;

const NO_STORE = { "Cache-Control": "no-store" };

/** A round counter from the body: a whole number 0–100, or 0. */
function counter(v: unknown): number {
  return typeof v === "number" && Number.isInteger(v) && v >= 0 && v <= 100 ? v : 0;
}

type Next = { pause: number; round: Required<KickRound> };

/** One batch, and what comes after it (null: nothing more for this run). */
async function runBatch(centerId: string, round: Required<KickRound>): Promise<Next | null> {
  try {
    const r = await runWorkerBatch(db, centerId, { budgetMs: BATCH_BUDGET_MS });
    // A campaign that just finished no longer needs its files.
    if (r.leased) await purgeFinishedMedia(db, centerId);
    if (!r.leased || !r.more) return null;
    if (r.backoff) return { pause: BACKOFF_PAUSE_MS, round: { failures: 0, queuedRounds: 0 } };
    if (!r.onlyQueued) return { pause: NEXT_BATCH_PAUSE_MS, round: { failures: 0, queuedRounds: 0 } };
    const queuedRounds = round.queuedRounds + 1;
    return queuedRounds <= MAX_QUEUED_ROUNDS ? { pause: QUEUED_PAUSE_MS, round: { failures: 0, queuedRounds } } : null;
  } catch (err) {
    logServerError("campaign worker", err);
    const failures = round.failures + 1;
    if (failures >= MAX_FAILING_ROUNDS) {
      logServerError("campaign worker", new Error(`stopped after ${failures} failing rounds in a row`));
      return null;
    }
    return { pause: FAILURE_PAUSE_MS, round: { failures, queuedRounds: 0 } };
  }
}

async function run(centerId: string, startedAt: number, first: Required<KickRound>): Promise<void> {
  let round = first;
  for (;;) {
    const next = await runBatch(centerId, round);
    if (!next) return;
    await new Promise((resolve) => setTimeout(resolve, next.pause));
    round = next.round;
    const left = RUN_LIMIT_MS - (Date.now() - startedAt);
    if (left < BATCH_BUDGET_MS + BATCH_SLACK_MS + BACKOFF_PAUSE_MS + KICK_WAIT_MS) break;
  }
  await kickWorker(centerId, round);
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
  after(() => run(centerId, startedAt, round));
  return Response.json({ accepted: true }, { status: 202, headers: NO_STORE });
}
