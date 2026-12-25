import "server-only";
import { and, asc, desc, eq, gt, gte, inArray, isNull, like, not, or, sql } from "drizzle-orm";
import { z } from "zod";
import {
  campaignAttachments,
  campaignPhones,
  campaignRecipients,
  campaigns,
  centers,
  whatsappPhones,
  whatsappTests,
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
import { MESSAGE_MAX } from "@/lib/campaigns/message";
import { MAY_STILL_SEND_MS, NO_RESULT, UNCLEAR_STARTS, cancelledError, partCount } from "@/lib/campaigns/parts";
import { parseInternational } from "@/lib/campaigns/international";
import { MAX_RECIPIENTS, checkCampaignMobile, toCampaignMobile } from "@/lib/campaigns/recipients";
import { SHOWN_STATUSES, type ShownStatus } from "@/lib/campaigns/shown-status";
import { ForbiddenError, NotFoundError, ValidationError } from "@/lib/errors";
import { can, requirePermission } from "@/lib/permissions";
import type { CampaignPhone } from "@/lib/whatsapp/phones";
import { recordActivity } from "../activity";
import type { Actor } from "../actor";
import { centerFilter, isUuid, requireWriteCenter, type CenterScope } from "../scope";
import { parseInput } from "../validate";
import { branchPhones } from "../whatsapp/phones";
import { TEST_WAIT_MS } from "../whatsapp/sync";
import { attachmentsOf, type CampaignMedia } from "./attachments";
import { settleStale } from "./settle";

export type { CampaignMedia };

/**
 * WhatsApp campaigns of a branch (spec 2026-12-13-campaigns-design). Permissions: view to see;
 * add to create, test and start; edit to pause, resume, cancel and send again to failed numbers; delete to delete a draft or
 * a finished campaign. A campaign of another branch reads as not found.
 */

export const RECIPIENTS_PER_PAGE = 100;

const MAX = { name: 120, fileName: 200 } as const;
const RECIPIENT_NAME_MAX = 80;
const INSERT_CHUNK = 1000;
/** A branch's test messages in one minute. */
const TESTS_PER_MINUTE = 5;

export type RecipientCounts = Record<ShownStatus, number>;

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
  /** The branch's phones, and whether each can send right now. */
  phones: CampaignPhone[];
  /** The ones it is sent from; null for all of them, later ones too. */
  phoneIds: string[] | null;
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

/** The phones a campaign of this branch can be sent from, for the builder. Needs add. */
export async function phonesToPick(db: Db, actor: Actor, scope: CenterScope): Promise<CampaignPhone[]> {
  requirePermission(actor, "campaigns.add");
  return branchPhones(db, requireWriteCenter(scope));
}

/** Refuses when none of these phones (null: any of the branch's) is linked to WhatsApp. */
async function requireLinkedPhone(tx: Executor, centerId: string, phoneIds: string[] | null): Promise<void> {
  const linked = await tx.$count(
    whatsappPhones,
    and(
      eq(whatsappPhones.centerId, centerId),
      inArray(whatsappPhones.state, ["connected", "offline"]),
      phoneIds ? inArray(whatsappPhones.id, phoneIds) : undefined,
    ),
  );
  if (linked === 0) throw new ValidationError(phoneIds ? "campaignPhonesGone" : "whatsAppNotConnected");
}

/** The phones picked for a campaign; null when it uses all of the branch's. */
async function pickedPhones(tx: Executor, campaignId: string): Promise<string[] | null> {
  const [row] = await tx.select({ all: campaigns.allPhones }).from(campaigns).where(eq(campaigns.id, campaignId));
  if (row?.all) return null;
  const rows = await tx
    .select({ id: campaignPhones.phoneId })
    .from(campaignPhones)
    .where(eq(campaignPhones.campaignId, campaignId));
  return rows.map((r) => r.id);
}

/** The picked phones as sent by the browser: null for all, else at least one of this branch's. */
async function phoneChoice(tx: Executor, centerId: string, raw: unknown): Promise<string[] | null> {
  if (raw === null || raw === undefined) return null;
  const ids = Array.isArray(raw) ? [...new Set(raw)] : [];
  if (ids.length === 0) throw new ValidationError("invalid", { phones: { code: "pickPhone" } });
  if (ids.length > 100 || !ids.every(isUuid)) throw new NotFoundError();
  const found = await tx.$count(whatsappPhones, and(eq(whatsappPhones.centerId, centerId), inArray(whatsappPhones.id, ids)));
  // One was removed since the page was opened.
  if (found !== ids.length) throw new ValidationError("campaignPhonesGone");
  return ids;
}

async function savePhones(tx: Executor, campaignId: string, centerId: string, ids: string[] | null): Promise<void> {
  await tx.delete(campaignPhones).where(eq(campaignPhones.campaignId, campaignId));
  await tx.update(campaigns).set({ allPhones: ids === null }).where(eq(campaigns.id, campaignId));
  if (ids) await tx.insert(campaignPhones).values(ids.map((phoneId) => ({ campaignId, phoneId, centerId })));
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
  const phoneIds = await pickedPhones(db, id);
  const phones = await branchPhones(db, row.centerId);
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
    phones,
    phoneIds,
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

// --- writes --------------------------------------------------------------------------------

/**
 * A new draft campaign in the chosen branch: `centerId` is the branch the builder was opened
 * for, and must still be the switcher's branch. It is sent from all the branch's phones, or the
 * `phones` picked, at least one of them linked; the recipients are checked again here (1 to 5,000
 * after cleaning); an attachment must be a file in the public Blob store.
 */
export async function createCampaign(
  db: Db,
  actor: Actor,
  scope: CenterScope,
  input: {
    centerId?: unknown;
    name?: unknown;
    message?: unknown;
    recipients?: unknown;
    attachments?: unknown;
    phones?: unknown;
  },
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
    const phoneIds = await phoneChoice(tx, centerId, input.phones);
    await requireLinkedPhone(tx, centerId, phoneIds);
    const [created] = await tx
      .insert(campaigns)
      .values({
        centerId,
        name: data.name,
        message: data.message,
        createdBy: actor.userId,
      })
      .returning({ id: campaigns.id });
    if (phoneIds) await savePhones(tx, created.id, centerId, phoneIds);
    if (data.attachments.length > 0) {
      await tx
        .insert(campaignAttachments)
        .values(data.attachments.map((a, position) => ({ campaignId: created.id, centerId, position, ...a })));
    }
    for (let i = 0; i < recipients.length; i += INSERT_CHUNK) {
      await tx
        .insert(campaignRecipients)
        .values(
          // `position` keeps the uploaded order: the phones send in it.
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

/** Changes which phones a campaign that isn't over is sent from (null: all). Needs edit. */
export async function setCampaignPhones(
  db: Db,
  actor: Actor,
  scope: CenterScope,
  id: string,
  phones: unknown,
): Promise<void> {
  requirePermission(actor, "campaigns.edit");
  await db.transaction(async (tx) => {
    const row = await lockCampaign(tx, scope, id);
    if (row.status !== "draft" && row.status !== "sending" && row.status !== "paused") throw stateError();
    const ids = await phoneChoice(tx, row.centerId, phones);
    await savePhones(tx, row.id, row.centerId, ids);
    await recordActivity(tx, {
      actor,
      centerId: row.centerId,
      action: "campaign.phones",
      entity: "campaign",
      entityId: row.id,
      details: { name: row.name, ...(ids ? { phones: ids.length } : {}) },
    });
  });
}

/**
 * Starts a draft (needs add) or resumes a paused campaign (needs edit): it becomes `sending`,
 * `started_at` is set the first time and any pause reason is cleared. The phones' computer takes
 * its numbers from there (the action wakes it).
 */
export async function startCampaign(db: Db, actor: Actor, scope: CenterScope, id: string): Promise<void> {
  if (!can(actor, "campaigns.add") && !can(actor, "campaigns.edit")) throw new ForbiddenError();
  await db.transaction(async (tx) => {
    const row = await lockCampaign(tx, scope, id);
    if (row.status === "draft") requirePermission(actor, "campaigns.add");
    else if (row.status === "paused") requirePermission(actor, "campaigns.edit");
    else throw stateError();
    await requireLinkedPhone(tx, row.centerId, await pickedPhones(tx, row.id));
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
  });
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
  return db.transaction(async (tx) => {
    const row = await lockCampaign(tx, scope, id);
    if (row.status !== "sending" && row.status !== "paused" && row.status !== "done") throw stateError();
    await requireLinkedPhone(tx, row.centerId, await pickedPhones(tx, row.id));
    const attachments = await attachmentsOf(tx, row.id);
    if (attachments.some((a) => !a.url)) throw new ValidationError("campaignFilesGone");
    const parts = partCount(attachments.length);
    const again = await tx
      .update(campaignRecipients)
      .set({
        status: "pending",
        error: null,
        queuedUuid: null,
        phoneId: null,
        queuedAt: null,
        sentAt: null,
        lastCheckedAt: null,
        attempts: 0,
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
    return { count: again.length };
  });
}

/** Pauses a sending campaign: no phone takes another of its numbers. Needs edit. */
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
 * Cancels a draft, sending or paused campaign: whoever is still waiting is skipped. A number a
 * phone is sending to right now keeps its result. A number left mid-way (some of its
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
 * The open campaign page's nudge: numbers whose computer went silent are given up on, so the
 * campaign never hangs. Needs view.
 */
export async function nudgeCampaign(db: Db, actor: Actor, scope: CenterScope, id: string): Promise<void> {
  requirePermission(actor, "campaigns.view");
  if (!isUuid(id)) throw new NotFoundError();
  const [row] = await db
    .select({ centerId: campaigns.centerId })
    .from(campaigns)
    .where(and(eq(campaigns.id, id), centerFilter(campaigns.centerId, scope)));
  if (!row) throw new NotFoundError();
  const inHand = await db.$count(
    campaignRecipients,
    and(eq(campaignRecipients.campaignId, id), inArray(campaignRecipients.status, ["sending", "queued"])),
  );
  if (inHand > 0) await settleStale(db, row.centerId);
}

/**
 * Asks for the message to be sent once to `mobile` (the campaign formats: Egyptian, or with its
 * country code), personalized with the name «تجربة», with every attachment as a campaign would.
 * The first of the branch's phones to check in sends it; `testResult` says how it went. Needs add.
 */
export async function sendTestMessage(
  db: Db,
  actor: Actor,
  scope: CenterScope,
  input: { centerId: string; mobile?: unknown; message?: unknown; attachments?: unknown },
): Promise<{ id: string }> {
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
  return db.transaction(async (tx) => {
    const usable = await tx.$count(
      whatsappPhones,
      and(
        eq(whatsappPhones.centerId, centerId),
        inArray(whatsappPhones.state, ["connected", "offline"]),
        eq(whatsappPhones.enabled, true),
        isNull(whatsappPhones.stopReason),
      ),
    );
    if (usable === 0) throw new ValidationError("whatsAppNotConnected");
    const recent = await tx.$count(
      whatsappTests,
      and(eq(whatsappTests.centerId, centerId), gt(whatsappTests.createdAt, sql`now() - interval '60 seconds'`)),
    );
    if (recent >= TESTS_PER_MINUTE) throw new ValidationError("tooManyTests");
    const [row] = await tx
      .insert(whatsappTests)
      .values({ centerId, mobile: checked.mobile, message: data.message, attachments: data.attachments, createdBy: actor.userId })
      .returning({ id: whatsappTests.id });
    await recordActivity(tx, {
      actor,
      centerId,
      action: "campaign.test",
      entity: "campaign",
      entityId: null,
      details: { attachments: data.attachments.map((a) => a.kind) },
    });
    return row;
  });
}

/** `noPhone`: no phone took it in time. `unknown`: one took it and went silent. */
export type TestResult =
  | { state: "waiting" }
  | { state: "sent"; phone: string | null }
  | { state: "failed"; why: "noPhone" | "unknown" | "refused"; error: string | null };

/** How a test message went. A phone that took one has a while longer to report. Needs add. */
export async function testResult(
  db: Db,
  actor: Actor,
  scope: CenterScope,
  id: string,
  now: Date = new Date(),
): Promise<TestResult> {
  requirePermission(actor, "campaigns.add");
  if (!isUuid(id)) throw new NotFoundError();
  const [row] = await db
    .select({
      status: whatsappTests.status,
      error: whatsappTests.error,
      claim: whatsappTests.claim,
      createdAt: whatsappTests.createdAt,
      phone: whatsappPhones.label,
    })
    .from(whatsappTests)
    .leftJoin(whatsappPhones, eq(whatsappPhones.id, whatsappTests.phoneId))
    .where(and(eq(whatsappTests.id, id), centerFilter(whatsappTests.centerId, scope)));
  if (!row) throw new NotFoundError();
  const age = now.getTime() - row.createdAt.getTime();
  if (row.status === "sent") return { state: "sent", phone: row.phone };
  if (row.status === "failed" && row.error) return { state: "failed", why: "refused", error: row.error };
  if (row.status === "failed" || (row.status === "pending" && age > TEST_WAIT_MS)) {
    return { state: "failed", why: row.claim ? "unknown" : "noPhone", error: null };
  }
  if (row.status === "sending" && age > 3 * TEST_WAIT_MS) return { state: "failed", why: "unknown", error: null };
  return { state: "waiting" };
}
