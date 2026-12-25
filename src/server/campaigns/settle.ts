import "server-only";
import { and, eq, inArray, lt, sql } from "drizzle-orm";
import { campaignRecipients, campaigns, phoneSends, whatsappTests } from "@/db/schema";
import type { Db, Executor } from "@/db/types";
import { NO_RESULT, cancelledError, interruptedError, partCount } from "@/lib/campaigns/parts";
import { attachmentsOf } from "./attachments";

/**
 * Closes what no phone will report on any more, so a campaign never hangs: numbers whose computer
 * went silent mid-send, and campaigns with nobody left.
 */

/** A number handed to a computer that said nothing about it for this long is given up on. */
export const STALE_MS = 15 * 60 * 1000;
const KEEP_SENDS_MS = 3 * 24 * 60 * 60 * 1000;
const KEEP_TESTS_MS = 24 * 60 * 60 * 1000;

type Claimed = { id: string; campaignId: string; partsSent: number };

/** Fails these numbers for a person to check: some of their messages may have arrived. */
async function interrupt(tx: Executor, rows: Claimed[]): Promise<void> {
  const totals = new Map<string, number>();
  for (const r of rows) {
    if (!totals.has(r.campaignId)) totals.set(r.campaignId, partCount((await attachmentsOf(tx, r.campaignId)).length));
    // `queued_uuid` stays: the computer's word is still taken if it comes late.
    await tx
      .update(campaignRecipients)
      .set({ status: "failed", error: interruptedError(r.partsSent, totals.get(r.campaignId)!) })
      .where(and(eq(campaignRecipients.id, r.id), eq(campaignRecipients.status, "sending")));
  }
}

const claimed = { id: campaignRecipients.id, campaignId: campaignRecipients.campaignId, partsSent: campaignRecipients.partsSent };

/** The phone moves to another computer: what the old one had in hand is no longer known for sure. */
export async function interruptPhone(tx: Executor, phoneId: string, now: Date): Promise<void> {
  const rows = await tx
    .select(claimed)
    .from(campaignRecipients)
    .where(and(eq(campaignRecipients.phoneId, phoneId), eq(campaignRecipients.status, "sending")));
  await interrupt(tx, rows);
  await tx
    .update(whatsappTests)
    .set({ status: "failed" })
    .where(and(eq(whatsappTests.phoneId, phoneId), eq(whatsappTests.status, "sending")));
  await finishCampaigns(tx, [...new Set(rows.map((r) => r.campaignId))], now);
}

/** Numbers that came back in line after their campaign was cancelled are skipped like the rest. */
export async function skipIfCancelled(tx: Executor, campaignIds: string[]): Promise<void> {
  if (campaignIds.length === 0) return;
  const rows = await tx
    .select(claimed)
    .from(campaignRecipients)
    .innerJoin(campaigns, eq(campaigns.id, campaignRecipients.campaignId))
    .where(and(inArray(campaigns.id, campaignIds), eq(campaigns.status, "cancelled"), eq(campaignRecipients.status, "pending")));
  for (const r of rows) {
    const total = r.partsSent > 0 ? partCount((await attachmentsOf(tx, r.campaignId)).length) : 0;
    await tx
      .update(campaignRecipients)
      .set(r.partsSent > 0 ? { status: "failed", error: cancelledError(r.partsSent, total) } : { status: "skipped" })
      .where(eq(campaignRecipients.id, r.id));
  }
}

/** A sending campaign with nobody left is done. */
export async function finishCampaigns(tx: Executor, ids: string[], now: Date): Promise<void> {
  if (ids.length === 0) return;
  await tx
    .update(campaigns)
    .set({ status: "done", finishedAt: now })
    .where(
      and(
        inArray(campaigns.id, ids),
        eq(campaigns.status, "sending"),
        sql`NOT EXISTS (SELECT 1 FROM ${campaignRecipients} WHERE ${campaignRecipients.campaignId} = ${campaigns.id} AND ${campaignRecipients.status} IN ('pending', 'sending', 'queued'))`,
      ),
    );
}

/**
 * Gives up on numbers whose computer went silent, in one branch or all of them (the daily job),
 * and on those the old Hypersender connection never answered for.
 */
export async function settleStale(db: Db, centerId?: string, now: Date = new Date()): Promise<void> {
  const here = centerId ? eq(campaignRecipients.centerId, centerId) : undefined;
  await db.transaction(async (tx) => {
    const silent = await tx
      .select(claimed)
      .from(campaignRecipients)
      .where(
        and(
          here,
          eq(campaignRecipients.status, "sending"),
          sql`coalesce(${campaignRecipients.lastCheckedAt}, ${campaignRecipients.queuedAt}, 'epoch') < ${new Date(now.getTime() - STALE_MS).toISOString()}::timestamptz`,
        ),
      );
    await interrupt(tx, silent);
    const old = await tx
      .update(campaignRecipients)
      .set({ status: "failed", error: NO_RESULT })
      .where(and(here, eq(campaignRecipients.status, "queued")))
      .returning({ campaignId: campaignRecipients.campaignId });
    const ids = [...new Set([...silent, ...old].map((r) => r.campaignId))];
    await finishCampaigns(tx, ids, now);
  });
}

/** The daily tidy-up: silent numbers everywhere, and old hand-overs and tests. */
export async function dailySettle(db: Db, now: Date = new Date()): Promise<void> {
  await settleStale(db, undefined, now);
  await db.delete(phoneSends).where(lt(phoneSends.at, new Date(now.getTime() - KEEP_SENDS_MS)));
  await db.delete(whatsappTests).where(lt(whatsappTests.createdAt, new Date(now.getTime() - KEEP_TESTS_MS)));
}
