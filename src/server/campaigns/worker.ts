import "server-only";
import { and, asc, desc, eq, gt, inArray, isNull, lt, or, sql } from "drizzle-orm";
import { db as appDb } from "@/db/client";
import { campaignRecipients, campaigns, whatsappConnections } from "@/db/schema";
import type { Db } from "@/db/types";
import { personalize } from "@/lib/campaigns/message";
import { siteUrl } from "@/lib/site-url";
import { isUuid } from "@/lib/uuid";
import { recordActivity } from "../activity";
import { logServerError } from "../log";
import { chatIdFor, type Hypersender } from "../whatsapp/hypersender";
import { loadSender } from "../whatsapp/connections";

/**
 * The campaign worker (spec 2026-12-13-campaigns-design). `runWorkerBatch` sends one paced
 * batch for a branch while it holds the branch's lease; the worker route runs it and, while
 * work remains, re-invokes itself through `kickWorker` after the response.
 *
 * `sent_at` is the moment a message was handed to WhatsApp (queued); it is kept when the
 * result comes back, and the pace and the 24-hour give-up both read it.
 */

/** One batch's working time; the route's `maxDuration` is 60 s. */
export const BATCH_BUDGET_MS = 45_000;
/** The lease outlives the budget by this much, so a batch that dies frees the branch soon. */
const LEASE_GRACE_MS = 15_000;
/** Each Hypersender call gives up after this; no call starts unless it fits in the budget. */
const CALL_TIMEOUT_MS = 10_000;
/** Queued results looked up per batch, oldest first. */
const LOOKUPS_PER_BATCH = 50;
/** A message with no result this long after it was queued is given up as failed. */
const QUEUED_GIVE_UP_MS = 24 * 60 * 60 * 1000;
const NO_RESULT = "no result from WhatsApp";
const MINUTE_MS = 60_000;
/** How long `kickWorker` waits on the worker route: long enough to deliver the request. */
const KICK_WAIT_MS = 4_000;

export type WorkerSender = { client: Hypersender; perMinute: number };

export type WorkerDeps = {
  /** The branch's sender; loaded from its connection when left out. */
  sender?: WorkerSender | null;
  now?: () => Date;
  sleep?: (ms: number) => Promise<void>;
  budgetMs?: number;
};

export type WorkerBatchResult = {
  /** Messages handed to WhatsApp in this batch. */
  sent: number;
  /** Work remains for the branch. */
  more: boolean;
  /** This batch held the branch's lease (false: another worker was on it, or nothing to lease). */
  leased: boolean;
};

type AutoPauseReason = "whatsappAuth" | "whatsappNotConnected";

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * Work for a campaign: a sending campaign with numbers waiting or queued, or a paused or
 * cancelled one whose queued numbers still await their result.
 */
const hasWorkSql = sql`(
  (${campaigns.status} = 'sending' AND EXISTS (
    SELECT 1 FROM ${campaignRecipients}
    WHERE ${campaignRecipients.campaignId} = ${campaigns.id}
      AND ${campaignRecipients.status} IN ('pending', 'queued')))
  OR (${campaigns.status} IN ('paused', 'cancelled') AND EXISTS (
    SELECT 1 FROM ${campaignRecipients}
    WHERE ${campaignRecipients.campaignId} = ${campaigns.id}
      AND ${campaignRecipients.status} = 'queued'))
)`;

/** The branches with work, or just `centerId` when it has some. */
async function branchesWithWork(db: Db, centerId?: string): Promise<string[]> {
  const rows = await db
    .selectDistinct({ centerId: campaigns.centerId })
    .from(campaigns)
    .where(and(centerId ? eq(campaigns.centerId, centerId) : undefined, hasWorkSql));
  return rows.map((r) => r.centerId);
}

/**
 * Pauses the branch's sending campaigns because its WhatsApp is gone or refuses the token.
 * Their numbers stay as they are (pending or queued); one activity row per campaign.
 */
async function autoPause(db: Db, centerId: string, reason: AutoPauseReason): Promise<void> {
  await db.transaction(async (tx) => {
    const paused = await tx
      .update(campaigns)
      .set({ status: "paused" })
      .where(and(eq(campaigns.centerId, centerId), eq(campaigns.status, "sending")))
      .returning({ id: campaigns.id });
    for (const c of paused) {
      await recordActivity(tx, {
        actor: null,
        centerId,
        action: "campaign.autoPause",
        entity: "campaign",
        entityId: c.id,
        details: { reason },
      });
    }
  });
}

/**
 * Sends one paced batch for the branch. Takes the branch's lease first (none → another worker
 * is on it: nothing is done); resolves queued results; then sends from the oldest sending
 * campaign until the budget is spent, reading the campaign's status before every send. A 429,
 * an outage or a timeout leaves the number pending and ends the batch; a 401/403 or a lost
 * connection pauses the branch's sending campaigns.
 */
export async function runWorkerBatch(db: Db, centerId: string, deps: WorkerDeps = {}): Promise<WorkerBatchResult> {
  const now = deps.now ?? (() => new Date());
  const sleep = deps.sleep ?? defaultSleep;
  const budgetMs = deps.budgetMs ?? BATCH_BUDGET_MS;
  if (!isUuid(centerId)) return { sent: 0, more: false, leased: false };

  const sender =
    deps.sender !== undefined ? deps.sender : await loadSender(db, centerId, { timeoutMs: CALL_TIMEOUT_MS });
  if (!sender) {
    await autoPause(db, centerId, "whatsappNotConnected");
    return { sent: 0, more: false, leased: false };
  }

  const deadline = now().getTime() + budgetMs;
  // No Hypersender call starts unless its timeout still fits in the budget.
  const lastCallAt = deadline - CALL_TIMEOUT_MS;
  const leaseUntil = new Date(deadline + LEASE_GRACE_MS);
  const leased = await db
    .update(whatsappConnections)
    .set({ leaseUntil })
    .where(
      and(
        eq(whatsappConnections.centerId, centerId),
        or(isNull(whatsappConnections.leaseUntil), lt(whatsappConnections.leaseUntil, now())),
      ),
    )
    .returning({ centerId: whatsappConnections.centerId });
  if (leased.length === 0) return { sent: 0, more: true, leased: false };

  try {
    const { client, perMinute } = sender;

    // 1. Results of what was already handed to WhatsApp, whatever the campaign's status now.
    const queued = await db
      .select({ id: campaignRecipients.id, uuid: campaignRecipients.queuedUuid, at: campaignRecipients.sentAt })
      .from(campaignRecipients)
      .where(and(eq(campaignRecipients.centerId, centerId), eq(campaignRecipients.status, "queued")))
      .orderBy(asc(campaignRecipients.sentAt), asc(campaignRecipients.id))
      .limit(LOOKUPS_PER_BATCH);
    for (const q of queued) {
      if (now().getTime() > lastCallAt) break;
      const result = q.uuid ? await client.queuedResult(q.uuid) : ({ state: "retry" } as const);
      const stillQueued = and(eq(campaignRecipients.id, q.id), eq(campaignRecipients.status, "queued"));
      if (result.state === "auth") {
        await autoPause(db, centerId, "whatsappAuth");
        return { sent: 0, more: false, leased: true };
      }
      if (result.state === "sent") {
        await db
          .update(campaignRecipients)
          .set({ status: "sent", sentAt: sql`coalesce(${campaignRecipients.sentAt}, ${now().toISOString()}::timestamptz)` })
          .where(stillQueued);
      } else if (result.state === "failed") {
        await db.update(campaignRecipients).set({ status: "failed", error: result.error }).where(stillQueued);
      } else if (q.at && now().getTime() - q.at.getTime() >= QUEUED_GIVE_UP_MS) {
        // Still processing, or the lookup failed (404 included), a day after it was queued.
        await db.update(campaignRecipients).set({ status: "failed", error: NO_RESULT }).where(stillQueued);
      }
    }

    // 2. New sends, paced.
    const intervalMs = MINUTE_MS / perMinute;

    /** Waits for the next free slot; false when it falls past the budget. */
    const waitForSlot = async (): Promise<boolean> => {
      for (;;) {
        const t = now().getTime();
        const recent = await db
          .select({ at: campaignRecipients.sentAt })
          .from(campaignRecipients)
          .where(and(eq(campaignRecipients.centerId, centerId), gt(campaignRecipients.sentAt, new Date(t - MINUTE_MS))))
          .orderBy(desc(campaignRecipients.sentAt))
          .limit(perMinute);
        let next = t;
        if (recent[0]?.at) next = Math.max(next, recent[0].at.getTime() + intervalMs);
        const oldest = recent.length >= perMinute ? recent[perMinute - 1].at : null;
        if (oldest) next = Math.max(next, oldest.getTime() + MINUTE_MS);
        if (next <= t) return true;
        if (next > lastCallAt) return false;
        await sleep(next - t);
      }
    };

    let sent = 0;
    while (now().getTime() <= lastCallAt) {
      if (!(await waitForSlot())) break;

      // The campaign's status is read here, right before the send: a pause or a cancel since
      // the last send stops the batch (or moves on to the next sending campaign).
      const [campaign] = await db
        .select({
          id: campaigns.id,
          message: campaigns.message,
          mediaUrl: campaigns.mediaUrl,
          mediaKind: campaigns.mediaKind,
          mediaMimetype: campaigns.mediaMimetype,
          mediaName: campaigns.mediaName,
        })
        .from(campaigns)
        .where(
          and(
            eq(campaigns.centerId, centerId),
            eq(campaigns.status, "sending"),
            sql`EXISTS (SELECT 1 FROM ${campaignRecipients} WHERE ${campaignRecipients.campaignId} = ${campaigns.id} AND ${campaignRecipients.status} = 'pending')`,
          ),
        )
        .orderBy(asc(campaigns.startedAt), asc(campaigns.createdAt), asc(campaigns.id))
        .limit(1);
      if (!campaign) break;
      const [recipient] = await db
        .select({ id: campaignRecipients.id, mobile: campaignRecipients.mobile, name: campaignRecipients.name })
        .from(campaignRecipients)
        .where(and(eq(campaignRecipients.campaignId, campaign.id), eq(campaignRecipients.status, "pending")))
        .orderBy(asc(campaignRecipients.id))
        .limit(1)
        .for("update", { skipLocked: true });
      if (!recipient) break;

      const text = personalize(campaign.message, recipient.name);
      const chatId = chatIdFor(recipient.mobile);
      const result =
        campaign.mediaUrl && campaign.mediaKind && campaign.mediaMimetype && campaign.mediaName
          ? await client.sendMedia(
              campaign.mediaKind,
              chatId,
              { url: campaign.mediaUrl, mimetype: campaign.mediaMimetype, fileName: campaign.mediaName },
              text,
            )
          : await client.sendText(chatId, text);
      const at = now();

      if (result.ok) {
        sent++;
        // A cancel meanwhile turned it `skipped`: it stays skipped, but the send is still
        // recorded (its time counts toward the pace).
        await db
          .update(campaignRecipients)
          .set({
            status: sql`CASE WHEN ${campaignRecipients.status} = 'pending' THEN 'queued' ELSE ${campaignRecipients.status} END`,
            queuedUuid: result.queuedUuid,
            attempts: sql`${campaignRecipients.attempts} + 1`,
            sentAt: at,
          })
          .where(and(eq(campaignRecipients.id, recipient.id), inArray(campaignRecipients.status, ["pending", "skipped"])));
        continue;
      }
      if (result.auth) {
        await autoPause(db, centerId, "whatsappAuth");
        return { sent, more: false, leased: true };
      }
      if (result.retry) break; // rate-limited or down: the number stays pending for the next run
      await db
        .update(campaignRecipients)
        .set({ status: "failed", error: result.error, attempts: sql`${campaignRecipients.attempts} + 1`, sentAt: at })
        .where(and(eq(campaignRecipients.id, recipient.id), eq(campaignRecipients.status, "pending")));
    }

    // 3. Sending campaigns with nothing waiting and nothing queued are done.
    await db
      .update(campaigns)
      .set({ status: "done", finishedAt: now() })
      .where(
        and(
          eq(campaigns.centerId, centerId),
          eq(campaigns.status, "sending"),
          sql`NOT EXISTS (SELECT 1 FROM ${campaignRecipients} WHERE ${campaignRecipients.campaignId} = ${campaigns.id} AND ${campaignRecipients.status} IN ('pending', 'queued'))`,
        ),
      );

    return { sent, more: (await branchesWithWork(db, centerId)).length > 0, leased: true };
  } finally {
    // Only this batch's own lease: if it ran over and another worker took the branch, that
    // lease stays.
    await db
      .update(whatsappConnections)
      .set({ leaseUntil: null })
      .where(and(eq(whatsappConnections.centerId, centerId), eq(whatsappConnections.leaseUntil, leaseUntil)));
  }
}

/** POSTs to the worker route for one branch; waits only long enough to deliver the request. */
async function postKick(centerId: string, secret: string, doFetch: typeof fetch): Promise<void> {
  try {
    const res = await doFetch(new URL("/api/campaigns/worker", siteUrl()), {
      method: "POST",
      headers: { Authorization: `Bearer ${secret}`, "Content-Type": "application/json" },
      body: JSON.stringify({ centerId }),
      signal: AbortSignal.timeout(KICK_WAIT_MS),
    });
    if (!res.ok) logServerError("campaign worker kick", new Error(`HTTP ${res.status}`));
  } catch (err) {
    // The batch takes longer than the wait: the request is delivered and the worker runs on.
    if (err instanceof Error && (err.name === "TimeoutError" || err.name === "AbortError")) return;
    logServerError("campaign worker kick", err);
  }
}

/**
 * Wakes the campaign worker for a branch, or for every branch with work when `centerId` is left
 * out. Cheap when there is nothing to do (one query, no request). Never throws; failures are
 * logged without the secret.
 */
export async function kickWorker(
  centerId?: string,
  deps: { db?: Db; fetch?: typeof fetch } = {},
): Promise<void> {
  try {
    if (centerId !== undefined && !isUuid(centerId)) return;
    const targets = await branchesWithWork(deps.db ?? appDb, centerId);
    if (targets.length === 0) return;
    const secret = process.env.CRON_SECRET;
    if (!secret || secret.length < 16) {
      logServerError("campaign worker kick", new Error("CRON_SECRET is not set"));
      return;
    }
    const doFetch = deps.fetch ?? fetch;
    await Promise.all(targets.map((id) => postKick(id, secret, doFetch)));
  } catch (err) {
    logServerError("campaign worker kick", err);
  }
}
