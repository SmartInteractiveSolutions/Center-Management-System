import "server-only";
import { after } from "next/server";
import { and, asc, desc, eq, gt, gte, inArray, isNull, like, not, or, sql } from "drizzle-orm";
import { z } from "zod";
import {
  campaignAttachments,
  campaignRecipients,
  campaignSends,
  campaigns,
  centers,
  whatsappConnections,
  type CampaignPauseReason,
  type CampaignStatus,
} from "@/db/schema";
import type { Db, Executor } from "@/db/types";
import {
  MAX_ATTACHMENTS,
  MEDIA_KINDS,
  cleanMimetype,
  isBlobMediaUrl,
  mediaKindFor,
  type MediaKind,
} from "@/lib/campaigns/media";
import { MESSAGE_MAX, personalize } from "@/lib/campaigns/message";
import { MAY_STILL_SEND_MS, NO_RESULT, UNCLEAR_STARTS, campaignParts, cancelledError, partCount } from "@/lib/campaigns/parts";
import { parseInternational } from "@/lib/campaigns/international";
import { MAX_RECIPIENTS, checkCampaignMobile, toCampaignMobile } from "@/lib/campaigns/recipients";
import { SHOWN_STATUSES, type ShownStatus } from "@/lib/campaigns/shown-status";
import { ForbiddenError, NotFoundError, ValidationError } from "@/lib/errors";
import { can, requirePermission } from "@/lib/permissions";
import { recordActivity } from "../activity";
import type { Actor } from "../actor";
import { centerFilter, isUuid, requireWriteCenter, type CenterScope } from "../scope";
import { parseInput } from "../validate";
import { chatIdFor, sendPart } from "../whatsapp/hypersender";
import { loadSender } from "../whatsapp/connections";
import { kickWorker, type KickMode } from "./kick";

/**
 * WhatsApp campaigns of a branch (spec 2026-12-13-campaigns-design). Permissions: view to see;
 * add to create, test and start; edit to pause, resume, cancel and send again to failed numbers; delete to delete a draft or
 * a finished campaign. A campaign of another branch reads as not found.
 */

export const RECIPIENTS_PER_PAGE = 100;

const MAX = { name: 120, fileName: 200 } as const;
const RECIPIENT_NAME_MAX = 80;
const INSERT_CHUNK = 1000;

/** "تجربة" (test) as code points: the name a test message is personalized with. */
const TEST_NAME = String.fromCharCode(0x062a, 0x062c, 0x0631, 0x0628, 0x0629);

export type RecipientCounts = Record<ShownStatus, number>;

/** `url` is empty once the file is deleted from storage (see media-cleanup). */
export type CampaignMedia = { url: string; kind: MediaKind; mimetype: string; fileName: string };

export type CampaignSummary = {
  id: string;
  centerId: string;
  centerName: string;
  centerNameEn: string | null;
  name: string;
  status: CampaignStatus;
  createdAt: Date;
  startedAt: Date | null;
  finishedAt: Date | null;
  counts: RecipientCounts;
  total: number;
};

export type CampaignRecipientRow = {
  id: string;
  mobile: string;
  name: string | null;
  status: ShownStatus;
  error: string | null;
  sentAt: Date | null;
};

export type CampaignDetail = CampaignSummary & {
  /** Why it paused itself; null when it was paused by hand, or isn't paused. */
  pausedReason: CampaignPauseReason | null;
  /** The failed numbers whose message may have arrived all the same (see `resendFailed`). */
  failedUnclear: number;
  /** Of those, the ones that can't be sent to again yet: see `MAY_STILL_SEND_MS`. */
  unclearTooSoon: number;
  message: string;
  /** In sending order: the first goes with the message as its caption. */
  attachments: CampaignMedia[];
  recipients: CampaignRecipientRow[];
  /** The recipients filter in use, or null for all. */
  filter: ShownStatus | null;
  page: number;
  pageCount: number;
};

const stateError = () => new ValidationError("campaignState");

// --- input ---------------------------------------------------------------------------------

const nameField = z.string("required").trim().min(1, "required").max(MAX.name, "tooLong");

const messageField = z
  .string("required")
  .refine((v) => v.trim().length > 0, "required")
  .transform((v) => v.trim())
  .refine((v) => v.length <= MESSAGE_MAX, "tooLong");

const attachmentItem = z
  .object(
    {
      url: z.unknown(),
      kind: z.unknown(),
      mimetype: z.unknown(),
      fileName: z.unknown(),
    },
    "mediaInvalid",
  )
  .transform((m, ctx): CampaignMedia => {
    const fileName = typeof m.fileName === "string" ? Array.from(m.fileName.trim()).slice(0, MAX.fileName).join("") : "";
    const mimetype = typeof m.mimetype === "string" ? cleanMimetype(m.mimetype) : "";
    const kind = m.kind;
    if (
      !isBlobMediaUrl(m.url) ||
      !fileName ||
      !mimetype ||
      typeof kind !== "string" ||
      !(MEDIA_KINDS as readonly string[]).includes(kind) ||
      mediaKindFor(mimetype) !== kind
    ) {
      ctx.addIssue({ code: "custom", message: "mediaInvalid" });
      return z.NEVER;
    }
    return { url: m.url, kind: kind as MediaKind, mimetype, fileName };
  });

/** Up to 5 attachments, in sending order; one that isn't a valid Blob file refuses them all. */
const attachmentsField = z.array(attachmentItem, "mediaInvalid").max(MAX_ATTACHMENTS);

const createSchema = z.object({ name: nameField, message: messageField, attachments: attachmentsField });
const testSchema = z.object({ message: messageField, attachments: attachmentsField });

/** The attachments as sent (none when left out); more than 5 is refused before anything else is read. */
function attachmentsInput(raw: unknown): unknown {
  if (raw === undefined || raw === null) return [];
  if (Array.isArray(raw) && raw.length > MAX_ATTACHMENTS) {
    throw new ValidationError("invalid", {
      attachments: { code: "tooManyAttachments", params: { max: MAX_ATTACHMENTS } },
    });
  }
  return raw;
}

/**
 * The recipients again, on the server: whatever the browser sent is cleaned with the same
 * rules (Egyptian as 01XXXXXXXXX, numbers from abroad with their code as +E.164),
 * de-duplicated, and names cut to 80 characters. Bad numbers are dropped.
 */
function cleanRecipients(raw: unknown): { mobile: string; name: string | null }[] {
  if (!Array.isArray(raw) || raw.length === 0) throw new ValidationError("noRecipients");
  // Checked before any work: a list this long is refused whatever it holds.
  if (raw.length > MAX_RECIPIENTS) {
    throw new ValidationError({ code: "tooManyRecipients", params: { max: MAX_RECIPIENTS } });
  }
  const out: { mobile: string; name: string | null }[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (typeof item !== "object" || item === null) continue;
    const { mobile: rawMobile, name: rawName } = item as { mobile?: unknown; name?: unknown };
    const mobile = toCampaignMobile(rawMobile, parseInternational);
    if (!mobile || seen.has(mobile)) continue;
    seen.add(mobile);
    const name =
      typeof rawName === "string" ? Array.from(rawName.trim()).slice(0, RECIPIENT_NAME_MAX).join("").trim() : "";
    out.push({ mobile, name: name || null });
  }
  if (out.length === 0) throw new ValidationError("noRecipients");
  return out;
}

// --- reads ---------------------------------------------------------------------------------

/** Whether the branch has a WhatsApp connection. A yes/no only, so it needs no permission. */
export async function branchHasWhatsApp(db: Executor, centerId: string): Promise<boolean> {
  if (!isUuid(centerId)) return false;
  const [row] = await db
    .select({ id: whatsappConnections.centerId })
    .from(whatsappConnections)
    .where(eq(whatsappConnections.centerId, centerId));
  return !!row;
}

const emptyCounts = (): RecipientCounts => ({ pending: 0, sending: 0, queued: 0, sent: 0, unconfirmed: 0, failed: 0, skipped: 0 });

/** A failed number whose error leaves it open whether the message arrived. */
const noClearAnswer = or(
  isNull(campaignRecipients.error),
  ...UNCLEAR_STARTS.map((start) => like(campaignRecipients.error, `${start}%`)),
)!;

const shownStatus = sql<ShownStatus>`CASE WHEN ${campaignRecipients.status} = 'failed' AND ${noClearAnswer} THEN 'unconfirmed' ELSE ${campaignRecipients.status} END`;

/** Recipients per shown status for each campaign. */
async function countsFor(db: Executor, ids: string[]): Promise<Map<string, RecipientCounts>> {
  const out = new Map<string, RecipientCounts>(ids.map((id) => [id, emptyCounts()]));
  if (ids.length === 0) return out;
  const rows = await db
    .select({
      campaignId: campaignRecipients.campaignId,
      status: shownStatus,
      n: sql<number>`count(*)::int`,
    })
    .from(campaignRecipients)
    .where(inArray(campaignRecipients.campaignId, ids))
    .groupBy(campaignRecipients.campaignId, sql`2`); // the shown status
  for (const r of rows) {
    const c = out.get(r.campaignId);
    if (c && (SHOWN_STATUSES as readonly string[]).includes(r.status)) c[r.status] = Number(r.n);
  }
  return out;
}

const failedIn = (campaignId: string) =>
  and(eq(campaignRecipients.campaignId, campaignId), eq(campaignRecipients.status, "failed"));

/**
 * A failed number that may have got the message, or some of its `parts` messages; the rest were
 * refused, so nothing reaches them twice. Only the last message's result is looked up: when that one
 * failed, the ones before it may have arrived.
 */
const unclearSql = (parts: number) =>
  or(
    noClearAnswer,
    parts > 1 ? gte(campaignRecipients.partsSent, parts) : undefined,
  )!;

/** A number with no result whose message may still go out: sending again now could reach it twice. */
const tooSoon = () =>
  and(
    like(campaignRecipients.error, `${NO_RESULT}%`),
    gt(campaignRecipients.queuedAt, new Date(Date.now() - MAY_STILL_SEND_MS)),
  )!;

const total = (c: RecipientCounts) => c.pending + c.sending + c.queued + c.sent + c.unconfirmed + c.failed + c.skipped;

const summaryColumns = {
  id: campaigns.id,
  centerId: campaigns.centerId,
  centerName: centers.name,
  centerNameEn: centers.nameEn,
  name: campaigns.name,
  status: campaigns.status,
  createdAt: campaigns.createdAt,
  startedAt: campaigns.startedAt,
  finishedAt: campaigns.finishedAt,
};

/** The campaigns in scope, newest first, with their recipients counted per status. */
export async function listCampaigns(db: Db, actor: Actor, scope: CenterScope): Promise<CampaignSummary[]> {
  requirePermission(actor, "campaigns.view");
  const rows = await db
    .select(summaryColumns)
    .from(campaigns)
    .innerJoin(centers, eq(centers.id, campaigns.centerId))
    .where(centerFilter(campaigns.centerId, scope))
    .orderBy(desc(campaigns.createdAt), desc(campaigns.id));
  const counts = await countsFor(
    db,
    rows.map((r) => r.id),
  );
  return rows.map((r) => {
    const c = counts.get(r.id) ?? emptyCounts();
    return { ...r, counts: c, total: total(c) };
  });
}

/** One campaign with a page of its recipients (100 a page), optionally of one status. */
export async function getCampaign(
  db: Db,
  actor: Actor,
  scope: CenterScope,
  id: string,
  opts: { status?: ShownStatus; page?: number } = {},
): Promise<CampaignDetail> {
  requirePermission(actor, "campaigns.view");
  if (!isUuid(id)) throw new NotFoundError();
  const [row] = await db
    .select({
      ...summaryColumns,
      pausedReason: campaigns.pausedReason,
      message: campaigns.message,
    })
    .from(campaigns)
    .innerJoin(centers, eq(centers.id, campaigns.centerId))
    .where(and(eq(campaigns.id, id), centerFilter(campaigns.centerId, scope)));
  if (!row) throw new NotFoundError();

  const counts = (await countsFor(db, [id])).get(id) ?? emptyCounts();
  const filter = opts.status && (SHOWN_STATUSES as readonly string[]).includes(opts.status) ? opts.status : null;
  const matching = filter ? counts[filter] : total(counts);
  const pageCount = Math.max(1, Math.ceil(matching / RECIPIENTS_PER_PAGE));
  const wanted = Number.isInteger(opts.page) && opts.page! > 0 ? opts.page! : 1;
  const page = Math.min(wanted, pageCount);

  const recipients = await db
    .select({
      id: campaignRecipients.id,
      mobile: campaignRecipients.mobile,
      name: campaignRecipients.name,
      status: shownStatus,
      error: campaignRecipients.error,
      sentAt: campaignRecipients.sentAt,
    })
    .from(campaignRecipients)
    .where(
      and(
        eq(campaignRecipients.campaignId, id),
        filter ? eq(shownStatus, filter) : undefined,
      ),
    )
    .orderBy(asc(campaignRecipients.mobile))
    .limit(RECIPIENTS_PER_PAGE)
    .offset((page - 1) * RECIPIENTS_PER_PAGE);

  const attachments = await attachmentsOf(db, id);
  // Read after the counts: a number that failed in between isn't in them yet.
  const failedUnclear = Math.min(
    counts.failed + counts.unconfirmed,
    await db.$count(campaignRecipients, and(failedIn(id), unclearSql(partCount(attachments.length)))),
  );
  const unclearTooSoon = Math.min(failedUnclear, await db.$count(campaignRecipients, and(failedIn(id), tooSoon())));
  const { message, ...summary } = row;
  return {
    ...summary,
    counts,
    total: total(counts),
    failedUnclear,
    unclearTooSoon,
    message,
    attachments,
    recipients,
    filter,
    page,
    pageCount,
  };
}

/** One number of a campaign's results file. */
export type CampaignResultRow = {
  name: string | null;
  mobile: string;
  status: ShownStatus;
  error: string | null;
  sentAt: Date | null;
};

/**
 * A campaign's numbers in upload order with their results, all of them or those of one status
 * (any other value means all), for its results file. Needs view.
 */
export async function campaignResults(
  db: Db,
  actor: Actor,
  scope: CenterScope,
  id: string,
  status?: string | null,
): Promise<CampaignResultRow[]> {
  requirePermission(actor, "campaigns.view");
  if (!isUuid(id)) throw new NotFoundError();
  const [row] = await db
    .select({ id: campaigns.id })
    .from(campaigns)
    .where(and(eq(campaigns.id, id), centerFilter(campaigns.centerId, scope)));
  if (!row) throw new NotFoundError();
  const filter = SHOWN_STATUSES.find((s) => s === status);
  return db
    .select({
      name: campaignRecipients.name,
      mobile: campaignRecipients.mobile,
      status: shownStatus,
      error: campaignRecipients.error,
      sentAt: campaignRecipients.sentAt,
    })
    .from(campaignRecipients)
    .where(and(eq(campaignRecipients.campaignId, id), filter ? eq(shownStatus, filter) : undefined))
    .orderBy(asc(campaignRecipients.position), asc(campaignRecipients.id));
}

/** A campaign's attachments in sending order. */
export async function attachmentsOf(db: Executor, campaignId: string): Promise<CampaignMedia[]> {
  return db
    .select({
      url: campaignAttachments.url,
      kind: campaignAttachments.kind,
      mimetype: campaignAttachments.mimetype,
      fileName: campaignAttachments.fileName,
    })
    .from(campaignAttachments)
    .where(eq(campaignAttachments.campaignId, campaignId))
    .orderBy(asc(campaignAttachments.position));
}

// --- writes --------------------------------------------------------------------------------

/**
 * A new draft campaign in the chosen branch: `centerId` is the branch the builder was opened
 * for, and must still be the switcher's branch. The branch must have WhatsApp connected; the
 * recipients are checked again here (1 to 5,000 after cleaning); an attachment must be a
 * file in the public Blob store.
 */
export async function createCampaign(
  db: Db,
  actor: Actor,
  scope: CenterScope,
  input: { centerId?: unknown; name?: unknown; message?: unknown; recipients?: unknown; attachments?: unknown },
): Promise<{ id: string }> {
  requirePermission(actor, "campaigns.add");
  const centerId = requireWriteCenter(scope);
  // The builder was opened for one branch; if the switcher moved since, it isn't this one.
  if (input.centerId !== centerId) throw new NotFoundError();
  const data = parseInput(
    createSchema,
    { name: input.name, message: input.message, attachments: attachmentsInput(input.attachments) },
    { maxLengths: { name: MAX.name, message: MESSAGE_MAX } },
  );
  const recipients = cleanRecipients(input.recipients);

  return db.transaction(async (tx) => {
    if (!(await branchHasWhatsApp(tx, centerId))) throw new ValidationError("whatsAppNotConnected");
    const [created] = await tx
      .insert(campaigns)
      .values({
        centerId,
        name: data.name,
        message: data.message,
        createdBy: actor.userId,
      })
      .returning({ id: campaigns.id });
    if (data.attachments.length > 0) {
      await tx
        .insert(campaignAttachments)
        .values(data.attachments.map((a, position) => ({ campaignId: created.id, centerId, position, ...a })));
    }
    for (let i = 0; i < recipients.length; i += INSERT_CHUNK) {
      await tx
        .insert(campaignRecipients)
        .values(
          // `position` keeps the uploaded order: the worker sends in it.
          recipients.slice(i, i + INSERT_CHUNK).map((r, j) => ({ campaignId: created.id, centerId, position: i + j, ...r })),
        );
    }
    await recordActivity(tx, {
      actor,
      centerId,
      action: "campaign.create",
      entity: "campaign",
      entityId: created.id,
      details: { name: data.name, recipients: recipients.length, attachments: data.attachments.map((a) => a.kind) },
    });
    return { id: created.id };
  });
}

/** The campaign locked for a change, in scope, or not found. */
async function lockCampaign(
  tx: Executor,
  scope: CenterScope,
  id: string,
): Promise<{ id: string; centerId: string; name: string; status: CampaignStatus }> {
  if (!isUuid(id)) throw new NotFoundError();
  const [row] = await tx
    .select({ id: campaigns.id, centerId: campaigns.centerId, name: campaigns.name, status: campaigns.status })
    .from(campaigns)
    .where(and(eq(campaigns.id, id), centerFilter(campaigns.centerId, scope)))
    .for("update");
  if (!row) throw new NotFoundError();
  return row;
}

/** Wakes the worker once the response is out (it never delays the action). */
function kickAfterResponse(centerId: string, mode: KickMode): void {
  after(() => kickWorker(centerId, mode));
}

/**
 * Starts a draft (needs add) or resumes a paused campaign (needs edit): it becomes `sending`,
 * `started_at` is set the first time, any pause reason is cleared, and the worker is woken
 * after the response. Resuming while the cause is still there pauses it again, with the reason.
 */
export async function startCampaign(db: Db, actor: Actor, scope: CenterScope, id: string): Promise<void> {
  if (!can(actor, "campaigns.add") && !can(actor, "campaigns.edit")) throw new ForbiddenError();
  const centerId = await db.transaction(async (tx) => {
    const row = await lockCampaign(tx, scope, id);
    if (row.status === "draft") requirePermission(actor, "campaigns.add");
    else if (row.status === "paused") requirePermission(actor, "campaigns.edit");
    else throw stateError();
    if (!(await branchHasWhatsApp(tx, row.centerId))) throw new ValidationError("whatsAppNotConnected");
    await tx
      .update(campaigns)
      .set({ status: "sending", pausedReason: null, startedAt: sql`coalesce(${campaigns.startedAt}, now())` })
      .where(eq(campaigns.id, row.id));
    await recordActivity(tx, {
      actor,
      centerId: row.centerId,
      action: row.status === "draft" ? "campaign.start" : "campaign.resume",
      entity: "campaign",
      entityId: row.id,
      details: { name: row.name },
    });
    return row.centerId;
  });
  kickAfterResponse(centerId, "start");
}

/**
 * Sends a campaign again to its failed numbers: they go back in line and it becomes `sending`
 * (paused or done before), so whoever was still waiting gets it too. By default only the numbers
 * WhatsApp refused; with `unclear`, only those that may have got some of it, which a person chooses
 * knowing they may get it twice: `expected` is how many the person was shown, and any other number
 * is refused, as more may have been given up since. One with no result waits a day first. A number
 * cut short between its messages carries on from the one that failed; one that was handed them all
 * gets them all again. Refused once the campaign's files are deleted. Returns how many numbers.
 * Needs edit.
 */
export async function resendFailed(
  db: Db,
  actor: Actor,
  scope: CenterScope,
  id: string,
  opts: { unclear: false } | { unclear: true; expected: number },
): Promise<{ count: number }> {
  requirePermission(actor, "campaigns.edit");
  const { centerId, count } = await db.transaction(async (tx) => {
    const row = await lockCampaign(tx, scope, id);
    if (row.status !== "sending" && row.status !== "paused" && row.status !== "done") throw stateError();
    if (!(await branchHasWhatsApp(tx, row.centerId))) throw new ValidationError("whatsAppNotConnected");
    const attachments = await attachmentsOf(tx, row.id);
    if (attachments.some((a) => !a.url)) throw new ValidationError("campaignFilesGone");
    const parts = partCount(attachments.length);
    const again = await tx
      .update(campaignRecipients)
      .set({
        status: "pending",
        error: null,
        queuedUuid: null,
        queuedAt: null,
        sentAt: null,
        lastCheckedAt: null,
        partsSent: sql`CASE WHEN ${campaignRecipients.partsSent} >= ${parts} THEN 0 ELSE ${campaignRecipients.partsSent} END`,
      })
      .where(and(failedIn(row.id), opts.unclear ? and(unclearSql(parts), not(tooSoon())) : not(unclearSql(parts))))
      .returning({ id: campaignRecipients.id });
    if (again.length === 0) throw new ValidationError("nothingToResend");
    if (opts.unclear && again.length !== opts.expected) throw new ValidationError("resendChanged"); // undoes it all
    await tx
      .update(campaigns)
      .set({ status: "sending", pausedReason: null, finishedAt: null })
      .where(eq(campaigns.id, row.id));
    await recordActivity(tx, {
      actor,
      centerId: row.centerId,
      action: "campaign.resend",
      entity: "campaign",
      entityId: row.id,
      details: { name: row.name, numbers: again.length, unclear: opts.unclear },
    });
    return { centerId: row.centerId, count: again.length };
  });
  kickAfterResponse(centerId, "start");
  return { count };
}

/** Pauses a sending campaign; the worker stops before its next send. Needs edit. */
export async function pauseCampaign(db: Db, actor: Actor, scope: CenterScope, id: string): Promise<void> {
  requirePermission(actor, "campaigns.edit");
  await db.transaction(async (tx) => {
    const row = await lockCampaign(tx, scope, id);
    if (row.status !== "sending") throw stateError();
    await tx.update(campaigns).set({ status: "paused", pausedReason: null }).where(eq(campaigns.id, row.id));
    await recordActivity(tx, {
      actor,
      centerId: row.centerId,
      action: "campaign.pause",
      entity: "campaign",
      entityId: row.id,
      details: { name: row.name },
    });
  });
}

/**
 * Cancels a draft, sending or paused campaign: whoever is still waiting is skipped. Messages
 * already handed to WhatsApp (queued) keep their result. A number left mid-way (some of its
 * messages went, the rest were waiting) is failed with how far it got, not skipped. Needs edit.
 */
export async function cancelCampaign(db: Db, actor: Actor, scope: CenterScope, id: string): Promise<void> {
  requirePermission(actor, "campaigns.edit");
  await db.transaction(async (tx) => {
    const row = await lockCampaign(tx, scope, id);
    if (row.status !== "draft" && row.status !== "sending" && row.status !== "paused") throw stateError();
    await tx.update(campaigns).set({ status: "cancelled", finishedAt: new Date() }).where(eq(campaigns.id, row.id));
    const waiting = and(eq(campaignRecipients.campaignId, row.id), eq(campaignRecipients.status, "pending"));
    const cutShort = await tx
      .select({ id: campaignRecipients.id, partsSent: campaignRecipients.partsSent })
      .from(campaignRecipients)
      .where(and(waiting, gt(campaignRecipients.partsSent, 0)));
    if (cutShort.length > 0) {
      const total = partCount((await attachmentsOf(tx, row.id)).length);
      for (const r of cutShort) {
        await tx
          .update(campaignRecipients)
          .set({ status: "failed", error: cancelledError(r.partsSent, total) })
          .where(and(eq(campaignRecipients.id, r.id), eq(campaignRecipients.status, "pending")));
      }
    }
    const skipped = await tx
      .update(campaignRecipients)
      .set({ status: "skipped" })
      .where(and(eq(campaignRecipients.campaignId, row.id), eq(campaignRecipients.status, "pending")))
      .returning({ id: campaignRecipients.id });
    await recordActivity(tx, {
      actor,
      centerId: row.centerId,
      action: "campaign.cancel",
      entity: "campaign",
      entityId: row.id,
      details: { name: row.name, skipped: skipped.length, cutShort: cutShort.length },
    });
  });
}

/** Deletes a draft, done or cancelled campaign with its recipients. Needs delete. */
export async function deleteCampaign(db: Db, actor: Actor, scope: CenterScope, id: string): Promise<void> {
  requirePermission(actor, "campaigns.delete");
  await db.transaction(async (tx) => {
    const row = await lockCampaign(tx, scope, id);
    if (row.status !== "draft" && row.status !== "done" && row.status !== "cancelled") throw stateError();
    // Its messages may still be going out (and need its files); their results would be lost.
    const inFlight = await tx.$count(
      campaignRecipients,
      and(eq(campaignRecipients.campaignId, row.id), inArray(campaignRecipients.status, ["sending", "queued"])),
    );
    if (inFlight > 0) throw new ValidationError("campaignStillSending");
    await tx.delete(campaigns).where(eq(campaigns.id, row.id));
    await recordActivity(tx, {
      actor,
      centerId: row.centerId,
      action: "campaign.delete",
      entity: "campaign",
      entityId: row.id,
      details: { name: row.name },
    });
  });
}

/**
 * The campaign page's nudge: when the campaign is sending, or still waits for results, the worker
 * is woken after the response. Read-only; needs view.
 */
export async function nudgeCampaign(db: Db, actor: Actor, scope: CenterScope, id: string): Promise<void> {
  requirePermission(actor, "campaigns.view");
  if (!isUuid(id)) throw new NotFoundError();
  const [row] = await db
    .select({ centerId: campaigns.centerId, status: campaigns.status })
    .from(campaigns)
    .where(and(eq(campaigns.id, id), centerFilter(campaigns.centerId, scope)));
  if (!row) throw new NotFoundError();
  const waiting =
    row.status !== "sending" &&
    (await db.$count(campaignRecipients, and(eq(campaignRecipients.campaignId, id), eq(campaignRecipients.status, "queued")))) > 0;
  if (row.status === "sending" || waiting) kickAfterResponse(row.centerId, "nudge");
}

/** The campaigns list's nudge: the worker of each branch that is sending is woken after the response. */
export function nudgeSending(rows: Pick<CampaignSummary, "centerId" | "status">[]): void {
  const branches = new Set(rows.filter((r) => r.status === "sending").map((r) => r.centerId));
  for (const centerId of branches) kickAfterResponse(centerId, "nudge");
}

/** The WhatsApp messages the branch handed over in the last 60 seconds (campaign parts and tests). */
async function sendsInLastMinute(db: Db, centerId: string): Promise<number> {
  const [row] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(campaignSends)
    .where(and(eq(campaignSends.centerId, centerId), gt(campaignSends.sentAt, sql`now() - interval '60 seconds'`)));
  return Number(row?.n ?? 0);
}

/**
 * Sends the message once to `mobile` (the campaign formats: Egyptian, or with its country code)
 * through the branch's WhatsApp, personalized with the name «تجربة», with every attachment as a
 * campaign would (the first with the message as its caption). Each message counts toward the
 * branch's pace. A refused send reads `whatsAppSendFailed` with Hypersender's message (the parts
 * after it aren't sent); when the parts don't fit in this minute's pace (an empty minute always
 * takes one test) it reads `tooManyTests`. Needs add.
 */
export async function sendTestMessage(
  db: Db,
  actor: Actor,
  scope: CenterScope,
  input: { centerId: string; mobile?: unknown; message?: unknown; attachments?: unknown },
  deps?: { fetch?: typeof fetch; timeoutMs?: number },
): Promise<void> {
  requirePermission(actor, "campaigns.add");
  const centerId = requireWriteCenter(scope);
  // The builder was opened for one branch; if the switcher moved since, it isn't this one.
  if (input.centerId !== centerId) throw new NotFoundError();
  const data = parseInput(
    testSchema,
    { message: input.message, attachments: attachmentsInput(input.attachments) },
    { maxLengths: { message: MESSAGE_MAX } },
  );
  const checked = checkCampaignMobile(input.mobile, parseInternational);
  if (!checked.ok) {
    const code =
      checked.reason === "noCountryCode"
        ? "needsCountryCode"
        : checked.reason === "badInternational"
          ? "invalidInternationalPhone"
          : "invalidPhone";
    throw new ValidationError("invalid", { mobile: { code } });
  }
  const mobile = checked.mobile;

  const sender = await loadSender(db, centerId, deps);
  if (!sender) throw new ValidationError("whatsAppNotConnected");
  const parts = campaignParts(personalize(data.message, TEST_NAME), data.attachments);
  // Every message counts toward the branch's pace, campaign parts and tests alike.
  const recent = await sendsInLastMinute(db, centerId);
  if (recent > 0 && recent + parts.length > sender.perMinute) throw new ValidationError("tooManyTests");
  const chatId = chatIdFor(mobile);
  for (const part of parts) {
    const result = await sendPart(sender.client, chatId, part);
    // A refused message was still handed over; one that never went (a retry) wasn't.
    if (result.ok || (!result.retry && !result.auth)) await db.insert(campaignSends).values({ centerId });
    if (!result.ok) throw new ValidationError({ code: "whatsAppSendFailed", params: { message: result.error } });
  }
  await recordActivity(db, {
    actor,
    centerId,
    action: "campaign.test",
    entity: "campaign",
    entityId: null,
    details: { attachments: data.attachments.map((a) => a.kind) },
  });
}
