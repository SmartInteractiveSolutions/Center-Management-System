import "server-only";
import { and, asc, count, desc, eq, gt, gte, inArray, isNotNull, isNull, lt, lte, not, or, sql } from "drizzle-orm";
import {
  campaignAttachments,
  campaignRecipients,
  campaignSends,
  campaigns,
  centers,
  whatsappConnections,
  type CampaignPauseReason,
} from "@/db/schema";
import type { Db } from "@/db/types";
import { personalize } from "@/lib/campaigns/message";
import {
  NO_RESULT,
  campaignParts,
  cancelledError,
  interruptedError,
  isUnsureError,
  partCount,
  refusedError,
  unsureError,
  type CampaignPart,
} from "@/lib/campaigns/parts";
import { isUuid } from "@/lib/uuid";
import { pauseSendingCampaigns } from "./auto-pause";
import { chatIdFor, sendPart, type Hypersender, type QueuedResult } from "../whatsapp/hypersender";
import { loadSender } from "../whatsapp/connections";

/**
 * The campaign worker (spec 2026-12-13-campaigns-design). `runWorkerBatch` sends one paced
 * batch for a branch while it holds the branch's lease; the branch's workflow run
 * (`src/workflows/send-campaigns.ts`, started by `kickWorker`) repeats it while work remains.
 *
 * A number is claimed (`sending`) before its send, so it is never sent twice: a claim left
 * behind by a send that died is failed for a person to check, never resent. With attachments a
 * number gets several messages (parts); `parts_sent` is stamped after each one WhatsApp takes,
 * so a resumed send starts at the next part and no part goes twice. A send whose answer is lost
 * (a timeout, a dropped connection, a 5xx) may have arrived, so it is failed the same way.
 */

/** One batch's working time. */
export const BATCH_BUDGET_MS = 38_000;
/** The lease outlives the budget by this much, so a batch that dies frees the branch soon. */
const LEASE_GRACE_MS = 15_000;
/** Each Hypersender call gives up after this; no call starts unless it fits in the budget. */
const CALL_TIMEOUT_MS = 10_000;
/** Hypersender refuses more result lookups a minute than this (measured 2026-12-17; its docs don't say). */
const LOOKUPS_PER_MINUTE = 3;
/**
 * A message with no result this long after it was queued is given up. Hypersender seems to drop
 * results some 12 minutes after the hand-over, whatever its docs say.
 */
const QUEUED_GIVE_UP_MS = 30 * 60 * 1000;
/** A message handed over this lately most likely has no result yet: the others are asked about first. */
const RESULT_READY_MS = 60_000;
/** A claim this old belongs to a send that died midway. */
const INTERRUPTED_AFTER_MS = 2 * 60 * 1000;
const MINUTE_MS = 60_000;
/** The send log keeps this much; the pace only reads the last minute. */
const SEND_LOG_KEEP_MS = 60 * 60 * 1000;
/** Numbers in a row that fail in their send (no success between) after which a campaign pauses itself. */
const MAX_FAILED_IN_A_ROW = 5;
/**
 * After a lost answer the next batches look whether Hypersender is up before they send, so an
 * outage costs one number, not one a batch. This long after it they try a number anyway, so a
 * look that is wrong can't hold a campaign for good; far enough apart that a day's outage
 * doesn't reach the cap above, and the campaign carries on by itself.
 */
const LOOK_FIRST_MS = 6 * 60 * MINUTE_MS;

export type WorkerSender = { client: Hypersender; perMinute: number };

export type WorkerDeps = {
  /** The branch's sender; loaded from its connection when left out. */
  sender?: WorkerSender | null;
  now?: () => Date;
  sleep?: (ms: number) => Promise<void>;
  budgetMs?: number;
};

export type WorkerBatchResult = {
  /** Messages handed to WhatsApp in this batch (each attachment counts). */
  sent: number;
  /** Work remains for the branch. */
  more: boolean;
  /** This batch held the branch's lease (false: another worker was on it, or no connection). */
  leased: boolean;
  /** WhatsApp rate-limited or was unreachable: wait longer before the next batch. */
  backoff: boolean;
  /** What remains is only waiting on WhatsApp's results (nothing to send now). */
  onlyQueued: boolean;
};

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

const recipientIn = (statuses: string) =>
  sql`EXISTS (SELECT 1 FROM ${campaignRecipients} WHERE ${campaignRecipients.campaignId} = ${campaigns.id} AND ${campaignRecipients.status} IN (${sql.raw(statuses)}))`;

/**
 * Work for a campaign: a sending one (with nothing left to send, a batch still has to finish it:
 * its last results may have come in while it was paused), or a paused or cancelled one with numbers
 * mid-send or queued (their results still matter).
 */
const hasWorkSql = sql`(
  ${campaigns.status} = 'sending'
  OR (${campaigns.status} IN ('paused', 'cancelled') AND ${recipientIn("'sending', 'queued'")})
)`;

const hasConnectionSql = sql`EXISTS (SELECT 1 FROM ${whatsappConnections} WHERE ${whatsappConnections.centerId} = ${campaigns.centerId})`;

/** The campaign's branch is not deleted (a deleted branch's campaigns are left alone). */
const branchLiveSql = sql`EXISTS (SELECT 1 FROM ${centers} WHERE ${centers.id} = ${campaigns.centerId} AND ${centers.deletedAt} IS NULL)`;

/**
 * The branches with work (or just `centerId`), and whether each has a WhatsApp connection.
 * Deleted branches never count.
 */
export async function branchesWithWork(db: Db, centerId?: string): Promise<{ centerId: string; connected: boolean }[]> {
  return db
    .selectDistinct({ centerId: campaigns.centerId, connected: sql<boolean>`${hasConnectionSql}` })
    .from(campaigns)
    .where(and(centerId ? eq(campaigns.centerId, centerId) : undefined, branchLiveSql, hasWorkSql));
}

/** Whether the branch exists and is not deleted. */
async function isLiveBranch(db: Db, centerId: string): Promise<boolean> {
  const [row] = await db
    .select({ id: centers.id })
    .from(centers)
    .where(and(eq(centers.id, centerId), isNull(centers.deletedAt)));
  return !!row;
}

/** Whether a sending campaign of the branch still has numbers waiting to be sent. */
async function hasPending(db: Db, centerId: string): Promise<boolean> {
  const [row] = await db
    .select({ id: campaigns.id })
    .from(campaigns)
    .where(and(eq(campaigns.centerId, centerId), eq(campaigns.status, "sending"), recipientIn("'pending'")))
    .limit(1);
  return !!row;
}

/** Whether the branch has numbers to send now and a WhatsApp connection to send them with. */
export async function hasUnsentWork(db: Db, centerId: string): Promise<boolean> {
  const [branch] = await branchesWithWork(db, centerId);
  return !!branch?.connected && (await hasPending(db, centerId));
}

/**
 * Whether the campaign's latest numbers failed in their send (refused, or the answer lost) as
 * many times in a row as the cap, across batches. One that got all its messages breaks the row,
 * even if WhatsApp reports it failed later. True at every multiple of the cap, so a resumed
 * campaign gets as many tries again.
 */
async function failedTooOften(db: Db, centerId: string, campaignId: string, parts: number): Promise<boolean> {
  const handed = and(
    eq(campaignRecipients.centerId, centerId),
    eq(campaignRecipients.campaignId, campaignId),
    isNotNull(campaignRecipients.queuedAt),
  );
  const failedInSend = and(eq(campaignRecipients.status, "failed"), lt(campaignRecipients.partsSent, parts))!;
  const [lastOk] = await db
    .select({ at: campaignRecipients.queuedAt })
    .from(campaignRecipients)
    .where(and(handed, not(failedInSend)))
    .orderBy(desc(campaignRecipients.queuedAt))
    .limit(1);
  const [{ n }] = await db
    .select({ n: count() })
    .from(campaignRecipients)
    .where(and(handed, failedInSend, lastOk?.at ? gt(campaignRecipients.queuedAt, lastOk.at) : undefined));
  return n > 0 && n % MAX_FAILED_IN_A_ROW === 0;
}

/** When the branch's latest number handed to WhatsApp lost its answer; null when it didn't. */
async function lastUnsureAt(db: Db, centerId: string): Promise<Date | null> {
  const [last] = await db
    .select({ error: campaignRecipients.error, at: campaignRecipients.queuedAt })
    .from(campaignRecipients)
    .where(and(eq(campaignRecipients.centerId, centerId), isNotNull(campaignRecipients.queuedAt)))
    .orderBy(desc(campaignRecipients.queuedAt))
    .limit(1);
  return last && isUnsureError(last.error) ? last.at : null;
}

/**
 * Pauses the branch's sending campaigns (or just `campaignId`) with the reason: WhatsApp is
 * gone, refuses the token, or refused too many numbers in a row. Their numbers stay as they
 * are (pending or queued); one activity row per campaign.
 */
async function autoPause(db: Db, centerId: string, reason: CampaignPauseReason, campaignId?: string): Promise<void> {
  await db.transaction((tx) => pauseSendingCampaigns(tx, centerId, reason, { campaignId }));
}

/**
 * Gives up, without asking WhatsApp: a claim older than 2 minutes (its send died midway: never
 * resent) and a queued message with no result half an hour after it was queued. That one most
 * likely went out; the last error Hypersender gave for it, if any, is kept as the reason.
 */
async function giveUpStale(db: Db, centerId: string, at: Date): Promise<void> {
  await db
    .delete(campaignSends)
    .where(and(eq(campaignSends.centerId, centerId), lt(campaignSends.sentAt, new Date(at.getTime() - SEND_LOG_KEEP_MS))));
  const ofBranch = eq(campaignRecipients.centerId, centerId);
  const staleClaim = and(
    ofBranch,
    eq(campaignRecipients.status, "sending"),
    or(isNull(campaignRecipients.queuedAt), lt(campaignRecipients.queuedAt, new Date(at.getTime() - INTERRUPTED_AFTER_MS))),
  );
  // Few at a time (one per send that died); each says how many of its messages went out.
  const stale = await db
    .select({
      id: campaignRecipients.id,
      partsSent: campaignRecipients.partsSent,
      attachments: count(campaignAttachments.id),
    })
    .from(campaignRecipients)
    .leftJoin(campaignAttachments, eq(campaignAttachments.campaignId, campaignRecipients.campaignId))
    .where(staleClaim)
    .groupBy(campaignRecipients.id);
  for (const r of stale) {
    await db
      .update(campaignRecipients)
      .set({ status: "failed", error: interruptedError(r.partsSent, partCount(r.attachments)) })
      .where(and(eq(campaignRecipients.id, r.id), staleClaim));
  }
  await db
    .update(campaignRecipients)
    .set({ status: "failed", error: sql`${NO_RESULT}::text || coalesce(' (' || ${campaignRecipients.error} || ')', '')` })
    .where(
      and(
        ofBranch,
        eq(campaignRecipients.status, "queued"),
        or(
          isNull(campaignRecipients.queuedAt),
          lt(campaignRecipients.queuedAt, new Date(at.getTime() - QUEUED_GIVE_UP_MS)),
        ),
      ),
    );
}

/**
 * The queued numbers of the branch to ask Hypersender about now: at most `LOOKUPS_PER_MINUTE` in
 * any minute, and none twice in one. At the usual pace that is too few for every number, and a
 * result is gone after some minutes, so the newest go first: working through the oldest would fall
 * behind until every answer came too late.
 */
async function resultsToAskFor(db: Db, centerId: string, at: Date): Promise<{ id: string; uuid: string | null }[]> {
  const ago = (ms: number) => new Date(at.getTime() - ms);
  const ofBranch = eq(campaignRecipients.centerId, centerId);
  const asked = await db.$count(campaignRecipients, and(ofBranch, gt(campaignRecipients.lastCheckedAt, ago(MINUTE_MS))));
  if (asked >= LOOKUPS_PER_MINUTE) return [];
  return db
    .select({ id: campaignRecipients.id, uuid: campaignRecipients.queuedUuid })
    .from(campaignRecipients)
    .where(
      and(
        ofBranch,
        eq(campaignRecipients.status, "queued"),
        gte(campaignRecipients.queuedAt, ago(QUEUED_GIVE_UP_MS)),
        or(isNull(campaignRecipients.lastCheckedAt), lte(campaignRecipients.lastCheckedAt, ago(MINUTE_MS))),
      ),
    )
    .orderBy(
      sql`${campaignRecipients.queuedAt} > ${ago(RESULT_READY_MS).toISOString()}::timestamptz`,
      sql`${campaignRecipients.lastCheckedAt} ASC NULLS FIRST`,
      desc(campaignRecipients.queuedAt),
      asc(campaignRecipients.id),
    )
    .limit(LOOKUPS_PER_MINUTE - asked);
}

/**
 * Sending campaigns with nothing waiting, mid-send or queued are done. They are locked first, so
 * the numbers are read after a "send again" in flight has put its own back in line.
 */
async function finishDone(db: Db, centerId: string, at: Date): Promise<void> {
  await db.transaction(async (tx) => {
    const sending = await tx
      .select({ id: campaigns.id })
      .from(campaigns)
      .where(and(eq(campaigns.centerId, centerId), eq(campaigns.status, "sending")))
      .orderBy(asc(campaigns.id))
      .for("update");
    if (sending.length === 0) return;
    await tx
      .update(campaigns)
      .set({ status: "done", finishedAt: at })
      .where(
        and(
          inArray(campaigns.id, sending.map((c) => c.id)),
          sql`NOT ${recipientIn("'pending', 'sending', 'queued'")}`,
        ),
      );
  });
}

/** A branch with no WhatsApp connection: its sending campaigns pause; stale numbers are given up. */
export async function settleWithoutSender(db: Db, centerId: string, at: Date): Promise<void> {
  await autoPause(db, centerId, "notConnected");
  await giveUpStale(db, centerId, at);
}

/**
 * Sends one paced batch for the branch. Takes the branch's lease first (none → another worker
 * is on it: nothing is done); looks up queued results; gives up stale numbers; then claims and
 * sends from the oldest sending campaign, in upload order, until the budget is spent. The
 * campaign must still be sending at each claim. A 429 or a connection that never opened returns
 * the number to pending and ends the batch with `backoff`; a lost answer fails the number for a
 * person to check and ends the batch the same way, and the next one looks before it sends; a
 * 401/403, a token that can't be opened or a lost connection pauses the branch's sending
 * campaigns; 5 numbers in a row that fail in their send pause that campaign. A deleted branch is
 * left alone.
 */
export async function runWorkerBatch(db: Db, centerId: string, deps: WorkerDeps = {}): Promise<WorkerBatchResult> {
  const now = deps.now ?? (() => new Date());
  const sleep = deps.sleep ?? defaultSleep;
  const budgetMs = deps.budgetMs ?? BATCH_BUDGET_MS;
  const idle = { sent: 0, more: false, leased: false, backoff: false, onlyQueued: false };
  if (!isUuid(centerId)) return idle;
  if (!(await isLiveBranch(db, centerId))) return idle;

  const sender =
    deps.sender !== undefined ? deps.sender : await loadSender(db, centerId, { timeoutMs: CALL_TIMEOUT_MS });
  if (!sender) {
    await settleWithoutSender(db, centerId, now());
    return idle;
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
  if (leased.length === 0) return { ...idle, more: true };

  const paused = { ...idle, leased: true };
  try {
    const { client, perMinute } = sender;

    // 1. Results of what was handed to WhatsApp, whatever the campaign's status now.
    const queued = await resultsToAskFor(db, centerId, now());
    let answered = 0;
    for (const q of queued) {
      if (now().getTime() > lastCallAt) break;
      const result: QueuedResult = q.uuid ? await client.queuedResult(q.uuid) : { state: "retry" };
      if (result.state === "auth") {
        await autoPause(db, centerId, "whatsappAuth");
        return paused;
      }
      if (result.state !== "retry") answered++;
      if (result.state === "limited") break; // not looked up: it keeps its place
      const at = now();
      const stillQueued = and(eq(campaignRecipients.id, q.id), eq(campaignRecipients.status, "queued"));
      if (result.state === "sent") {
        await db.update(campaignRecipients).set({ status: "sent", error: null, sentAt: at, lastCheckedAt: at }).where(stillQueued);
      } else if (result.state === "failed") {
        await db
          .update(campaignRecipients)
          .set({ status: "failed", error: result.error, lastCheckedAt: at })
          .where(stillQueued);
      } else {
        // Still processing, or the lookup failed (404 included: it says nothing new about the
        // message, so an earlier error stays its reason): asked again in a later run.
        const error = result.state === "retry" ? result.error : null;
        await db
          .update(campaignRecipients)
          .set({ lastCheckedAt: at, ...(error !== undefined ? { error } : {}) })
          .where(stillQueued);
      }
    }
    await giveUpStale(db, centerId, now());
    // The lookups took the whole batch without one answer: Hypersender hangs, so wait longer.
    let backoff = queued.length > 0 && answered === 0 && now().getTime() > lastCallAt;

    // 2. New sends, paced.
    const intervalMs = MINUTE_MS / perMinute;

    /** Waits for the next free slot; false when it falls past the budget. */
    const waitForSlot = async (): Promise<boolean> => {
      for (;;) {
        const t = now().getTime();
        const recent = await db
          .select({ at: campaignSends.sentAt })
          .from(campaignSends)
          .where(and(eq(campaignSends.centerId, centerId), gt(campaignSends.sentAt, new Date(t - MINUTE_MS))))
          .orderBy(desc(campaignSends.sentAt))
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

    /** Logs one message handed to WhatsApp (sent or refused) for the pace. */
    const logSend = (at: Date) => db.insert(campaignSends).values({ centerId, sentAt: at });
    const attachmentsCache = new Map<string, Parameters<typeof campaignParts>[1]>();
    const attachmentsFor = async (campaignId: string) => {
      let list = attachmentsCache.get(campaignId);
      if (!list) {
        list = await db
          .select({
            kind: campaignAttachments.kind,
            url: campaignAttachments.url,
            mimetype: campaignAttachments.mimetype,
            fileName: campaignAttachments.fileName,
          })
          .from(campaignAttachments)
          .where(eq(campaignAttachments.campaignId, campaignId))
          .orderBy(asc(campaignAttachments.position));
        attachmentsCache.set(campaignId, list);
      }
      return list;
    };

    let sent = 0;
    const lostAt = await lastUnsureAt(db, centerId);
    if (
      !backoff &&
      lostAt &&
      now().getTime() - lostAt.getTime() < LOOK_FIRST_MS &&
      now().getTime() <= lastCallAt &&
      (await hasPending(db, centerId))
    ) {
      const state = await client.checkConnection();
      if (state === "auth") {
        await autoPause(db, centerId, "whatsappAuth");
        return paused;
      }
      backoff = state === "down";
    }
    sending: while (!backoff && now().getTime() <= lastCallAt) {
      if (!(await waitForSlot())) break;

      const [campaign] = await db
        .select({ id: campaigns.id, message: campaigns.message })
        .from(campaigns)
        .where(and(eq(campaigns.centerId, centerId), eq(campaigns.status, "sending"), recipientIn("'pending'")))
        .orderBy(asc(campaigns.startedAt), asc(campaigns.createdAt), asc(campaigns.id))
        .limit(1);
      if (!campaign) break;

      // Claim the next number in upload order, only while the campaign is still sending (the
      // status is read here, right before the send: a pause or a cancel stops the batch).
      const claimedAt = now();
      const next = db
        .select({ id: campaignRecipients.id })
        .from(campaignRecipients)
        .where(and(eq(campaignRecipients.campaignId, campaign.id), eq(campaignRecipients.status, "pending")))
        .orderBy(asc(campaignRecipients.position), asc(campaignRecipients.id))
        .limit(1);
      const [recipient] = await db
        .update(campaignRecipients)
        .set({ status: "sending", queuedAt: claimedAt })
        .where(
          and(
            inArray(campaignRecipients.id, next),
            eq(campaignRecipients.status, "pending"),
            sql`EXISTS (SELECT 1 FROM ${campaigns} WHERE ${campaigns.id} = ${campaign.id} AND ${campaigns.status} = 'sending')`,
          ),
        )
        .returning({
          id: campaignRecipients.id,
          mobile: campaignRecipients.mobile,
          name: campaignRecipients.name,
          partsSent: campaignRecipients.partsSent,
        });
      if (!recipient) break;
      const claimed = and(eq(campaignRecipients.id, recipient.id), eq(campaignRecipients.status, "sending"));

      // A throw here leaves the claim: it is failed as interrupted later, never resent.
      const parts: CampaignPart[] = campaignParts(
        personalize(campaign.message, recipient.name),
        await attachmentsFor(campaign.id),
      );
      /**
       * Not sent (or not all of it): back in line, keeping the parts already sent, while the
       * campaign is sending or paused (a resume picks it up). A cancel skips only waiting
       * numbers, so if one came in meanwhile, this number is resolved here as the cancel would
       * have: skipped if none of its messages went, else failed with how far it got. The
       * campaign row is locked so a cancel in flight finishes first (it locks it for update).
       */
      const release = () =>
        db.transaction(async (tx) => {
          const [row] = await tx
            .select({ status: campaigns.status })
            .from(campaigns)
            .where(eq(campaigns.id, campaign.id))
            .for("share");
          const [held] = await tx
            .select({ partsSent: campaignRecipients.partsSent })
            .from(campaignRecipients)
            .where(claimed)
            .for("update");
          if (!held) return;
          const live = row?.status === "sending" || row?.status === "paused";
          await tx
            .update(campaignRecipients)
            .set(
              live
                ? { status: "pending", queuedAt: null }
                : held.partsSent === 0
                  ? { status: "skipped", queuedAt: null }
                  : { status: "failed", error: cancelledError(held.partsSent, parts.length) },
            )
            .where(claimed);
        });
      /**
       * Too many in a row: something is wrong with this list or this message, so a person should
       * look first. Those numbers stay failed; the branch's other campaigns carry on.
       */
      const pauseIfFailing = async () => {
        if (await failedTooOften(db, centerId, campaign.id, parts.length)) {
          await autoPause(db, centerId, "repeatedRefusals", campaign.id);
        }
      };
      const chatId = chatIdFor(recipient.mobile);

      for (let k = recipient.partsSent; k < parts.length; k++) {
        // Each part takes its own slot of the pace; one that doesn't fit in this batch waits
        // for the next one (the number goes back in line and resumes at this part).
        if (k > recipient.partsSent && (now().getTime() > lastCallAt || !(await waitForSlot()))) {
          await release();
          break sending;
        }
        const callAt = now();
        const result = await sendPart(client, chatId, parts[k]);

        if (result.ok) {
          sent++;
          await logSend(callAt);
          const last = k + 1 === parts.length;
          const [still] = await db
            .update(campaignRecipients)
            .set(
              last
                ? {
                    status: "queued",
                    partsSent: k + 1,
                    queuedUuid: result.queuedUuid,
                    queuedAt: now(),
                    attempts: sql`${campaignRecipients.attempts} + 1`,
                  }
                : { partsSent: k + 1, queuedUuid: result.queuedUuid, queuedAt: now() },
            )
            .where(claimed)
            .returning({ id: campaignRecipients.id });
          // The claim was taken away mid-send (failed as interrupted): no further part goes.
          if (!still) break;
          continue;
        }
        if (result.auth || result.retry) {
          await release();
          if (result.auth) {
            await autoPause(db, centerId, "whatsappAuth");
            return { ...paused, sent };
          }
          backoff = true; // rate-limited or down: the next batch waits longer
          break sending;
        }
        if (result.unsure) {
          // It may have gone out: it counts toward the pace and is never sent again.
          await logSend(callAt);
          await db
            .update(campaignRecipients)
            .set({
              status: "failed",
              error: unsureError(result.error, k, parts.length),
              attempts: sql`${campaignRecipients.attempts} + 1`,
            })
            .where(claimed);
          await pauseIfFailing();
          backoff = true; // most likely down: the next batch waits longer, and looks first
          break sending;
        }
        // Refused: it was handed over, so it counts toward the pace; the rest of this number's
        // parts aren't sent.
        await logSend(callAt);
        await db
          .update(campaignRecipients)
          .set({
            status: "failed",
            error: refusedError(result.error, k, parts.length),
            attempts: sql`${campaignRecipients.attempts} + 1`,
          })
          .where(claimed);
        await pauseIfFailing();
        break;
      }
    }

    // 3. Finished campaigns, and what is left.
    await finishDone(db, centerId, now());
    const more = (await branchesWithWork(db, centerId)).length > 0;
    const onlyQueued = more && !(await hasPending(db, centerId));
    return { sent, more, leased: true, backoff, onlyQueued };
  } finally {
    // Only this batch's own lease: if it ran over and another worker took the branch, that
    // lease stays.
    await db
      .update(whatsappConnections)
      .set({ leaseUntil: null })
      .where(and(eq(whatsappConnections.centerId, centerId), eq(whatsappConnections.leaseUntil, leaseUntil)));
  }
}
