import "server-only";
import { randomUUID } from "node:crypto";
import { and, asc, eq, exists, inArray, isNull, lt, ne, notInArray, or, sql } from "drizzle-orm";
import { z } from "zod";
import {
  campaignPhones,
  campaignRecipients,
  campaigns,
  phoneSends,
  whatsappPhones,
  whatsappSenders,
  whatsappTests,
} from "@/db/schema";
import type { Db, Executor } from "@/db/types";
import { addDays, cairoDate, cairoDayStart, cairoMinute } from "@/lib/cairo-today";
import { MISSING_FILE, NOT_ON_WHATSAPP, campaignParts, partCount, refusedError, unsureError, type CampaignPart } from "@/lib/campaigns/parts";
import { TEST_NAME, personalize } from "@/lib/campaigns/message";
import { SENDER_SILENT_MS } from "@/lib/whatsapp/phones";
import { recordActivity } from "../activity";
import { pauseSendingCampaigns } from "../campaigns/auto-pause";
import { attachmentsOf } from "../campaigns/attachments";
import { finishCampaigns, skipIfCancelled } from "../campaigns/settle";
import { sentTodayBy } from "./phones";

/**
 * One check-in of a computer that keeps the centre's phones connected. It says how each phone is
 * doing, what became of the messages it was given and which ones it still has; the answer says
 * which phones to keep connected or link, and gives each phone that may send now one number.
 *
 * Never sent twice: a number is claimed (`sending`) before it is handed over, and the computer
 * writes the claim to its disk before it sends. A claim it doesn't know at its next check-in never
 * reached it, so that number goes back in line; one it was given and lost is failed for a person
 * to check, never resent. The computer makes one check-in at a time.
 */

/** This many messages in a row refused, or never confirmed, stop a phone. */
export const REFUSALS_STOP = 5;
/** With nothing to send, the next check-in; the wake-up signal brings it forward. */
export const IDLE_MS = 30 * 60 * 1000;
/** With a message in hand it checks in at least this often, so the pages can tell it is on. */
export const WORKING_MS = SENDER_SILENT_MS - 60 * 1000;
/** While a phone is being linked: its code changes every 20 seconds or so. */
const LINKING_MS = 3_000;
const SOONEST_MS = 1_000;
/** A test message nobody picked up in this time is given up. */
export const TEST_WAIT_MS = 2 * 60 * 1000;
/** A number whose send never got off the ground this often is failed, so it can't hold up the rest. */
export const MAX_ATTEMPTS = 20;

const OUTCOMES = ["sent", "failed", "noWhatsApp", "unsure", "notSent", "restricted", "fileFailed"] as const;

const phoneReport = z.object({
  id: z.uuid(),
  link: z.string().max(40),
  state: z.enum(["linking", "connected", "offline", "unlinked"]),
  mobile: z.string().regex(/^[1-9][0-9]{6,17}$/).nullish(),
  qr: z.string().max(1000).nullish(),
  /** Connected, with no message in hand: it may be given one. */
  ready: z.boolean(),
});
const resultReport = z.object({
  claim: z.uuid(),
  outcome: z.enum(OUTCOMES),
  /** How many of the claim's messages WhatsApp took. */
  taken: z.number().int().min(0).max(5),
  error: z.string().nullish(),
});
export type PhoneReport = z.infer<typeof phoneReport>;
export type ResultReport = z.infer<typeof resultReport>;

export type SyncJob = { claim: string; phoneId: string; mobile: string; parts: CampaignPart[] };
export type SyncPhone = {
  id: string;
  want: "link" | "run" | "off";
  /** Which link this is: a login from an earlier one is no longer wanted. */
  link: string;
};
export type SyncAnswer = { phones: SyncPhone[]; jobs: SyncJob[]; nextMs: number; changed: string[] };

/** A list's readable items: a newer or broken app never blocks the rest of its check-in. */
function readable<T>(schema: z.ZodType<T>, raw: unknown, max: number): T[] {
  if (!Array.isArray(raw)) return [];
  return raw.slice(0, max).flatMap((item) => {
    const r = schema.safeParse(item);
    return r.success ? [r.data] : [];
  });
}

type Phone = typeof whatsappPhones.$inferSelect;
const linkOf = (p: Phone) => p.linkUntil?.toISOString() ?? "";

/**
 * `changed` in the answer lists the branches whose campaigns may have finished, for the caller to
 * tidy up after; it is not sent to the computer. `stale` refuses a check-in older than one already
 * taken in (held up on the way): it doesn't know what was handed out since, and would give a number
 * being sent right now to another phone.
 */
export async function syncSender(
  db: Db,
  senderId: string,
  body: unknown,
  now: Date = new Date(),
): Promise<SyncAnswer | { stale: number } | null> {
  const raw = (typeof body === "object" && body !== null ? body : {}) as Record<string, unknown>;
  const reports = new Map(readable(phoneReport, raw.phones, 100).map((p) => [p.id, p]));
  const results = readable(resultReport, raw.results, 500);
  // Every claim it names, even in a result that can't be read, is one it has.
  const known = Array.isArray(raw.busy)
    ? readable(z.uuid(), [...raw.busy, ...(Array.isArray(raw.results) ? raw.results.map((r) => (r as { claim?: unknown } | null)?.claim) : [])], 2000)
    : null;
  const turn = Number.isSafeInteger(raw.turn) ? (raw.turn as number) : 0;
  const version = typeof raw.version === "string" ? raw.version.slice(0, 20) : null;

  return db.transaction(async (tx) => {
    // The computer's row serialises its check-ins, should one be repeated.
    const [sender] = await tx
      .select({ lastTurn: whatsappSenders.lastTurn })
      .from(whatsappSenders)
      .where(eq(whatsappSenders.id, senderId))
      .for("update");
    if (!sender) return null;
    if (turn <= sender.lastTurn) return { stale: sender.lastTurn };
    await tx
      .update(whatsappSenders)
      .set({ lastSeenAt: now, lastTurn: turn, appVersion: version })
      .where(eq(whatsappSenders.id, senderId));

    const rows = await tx
      .select()
      .from(whatsappPhones)
      .where(eq(whatsappPhones.senderId, senderId))
      .orderBy(asc(whatsappPhones.id))
      .for("update");
    const phones: Phone[] = [];
    for (const row of rows) phones.push(await settlePhone(tx, row, reports.get(row.id), now));

    const changed = await takeResults(tx, phones, results, now);
    if (known) await settleClaims(tx, phones, known, now);

    const jobs: SyncJob[] = [];
    let nextMs = IDLE_MS;
    const sentToday = await sentTodayBy(tx, phones.map((p) => p.id), now);
    for (const phone of phones) {
      if (phone.state === "linking") nextMs = Math.min(nextMs, LINKING_MS);
      const report = reports.get(phone.id);
      const usable = phone.state === "connected" && phone.enabled && !phone.stopReason;
      const ready = usable && report?.link === linkOf(phone) && report.ready;
      const left = phone.perDay - (sentToday.get(phone.id) ?? 0);
      const due = dueAt(phone, left, now);
      let nextDue = due;
      if (ready) {
        const job = (await claimTest(tx, phone, left, now)) ?? (due <= now ? await claimNumber(tx, phone, left, now) : null);
        if (job) {
          jobs.push(job);
          const gap = 60_000 / phone.perMinute;
          const from = Math.max(now.getTime(), phone.nextAt?.getTime() ?? 0);
          nextDue = new Date(from + job.parts.length * gap);
          await tx.update(whatsappPhones).set({ nextAt: nextDue }).where(eq(whatsappPhones.id, phone.id));
        }
      }
      if (phone.enabled && !phone.stopReason && phone.state !== "unlinked" && (await hasWork(tx, phone))) {
        // A phone that is offline or busy checks in by itself when that changes, and one with room
        // for only some of the next number's messages waits for tomorrow.
        const wait = nextDue.getTime() - now.getTime();
        nextMs = Math.min(nextMs, wait > 0 ? Math.max(SOONEST_MS, wait) : WORKING_MS);
      }
    }
    return {
      phones: phones.map((p) => ({
        id: p.id,
        want: p.state === "linking" ? "link" : p.state === "unlinked" ? "off" : "run",
        link: linkOf(p),
      })),
      jobs,
      nextMs: Math.ceil(nextMs),
      changed,
    };
  });
}

/** Takes in what the computer says of a phone, and gives up a link whose code ran out. */
async function settlePhone(tx: Executor, phone: Phone, report: PhoneReport | undefined, now: Date): Promise<Phone> {
  const set: Partial<Phone> = {};
  const linking = phone.state === "linking";
  // A report on an earlier link says nothing about this one.
  const current = report && report.link === linkOf(phone) ? report : null;
  if (phone.state === "unlinked") {
    // Stays so till a person links it again.
  } else if (current && (current.state === "connected" || current.state === "offline") && (current.mobile || phone.mobile)) {
    const mobile = current.mobile ?? phone.mobile!;
    if (mobile !== phone.mobile || linking) {
      const same = and(eq(whatsappPhones.mobile, mobile), ne(whatsappPhones.id, phone.id));
      // An entry of the same number that is no longer linked gives the number up.
      await tx.update(whatsappPhones).set({ mobile: null }).where(and(same, eq(whatsappPhones.state, "unlinked")));
      const [other] = await tx.select({ id: whatsappPhones.id }).from(whatsappPhones).where(same);
      if (other) Object.assign(set, { state: "unlinked", duplicate: true, qr: null });
    }
    if (!set.state) Object.assign(set, { state: current.state, mobile, qr: null, duplicate: false });
  } else if (current?.state === "unlinked") {
    Object.assign(set, { state: "unlinked", qr: null });
  } else if (linking && (!phone.linkUntil || phone.linkUntil <= now)) {
    Object.assign(set, { state: "unlinked", qr: null });
  } else if (linking && current?.state === "linking") {
    Object.assign(set, { qr: current.qr ?? null });
  } else if (!linking && !current) {
    // The computer hasn't connected it yet (it has just started).
    Object.assign(set, { state: "offline" });
  }
  const news = Object.entries(set).some(([k, v]) => phone[k as keyof Phone] !== v);
  if (!news) return phone;
  await tx.update(whatsappPhones).set(set).where(eq(whatsappPhones.id, phone.id));
  return { ...phone, ...set };
}

const INTERRUPTED_LIKE = "sending was interrupted%";

/** Records what became of the messages handed over. A result told twice changes nothing. */
async function takeResults(tx: Executor, phones: Phone[], results: ResultReport[], now: Date): Promise<string[]> {
  const byClaim = new Map(results.map((r) => [r.claim, r]));
  if (byClaim.size === 0) return [];
  const claims = [...byClaim.keys()];

  for (const test of await tx
    .select({ id: whatsappTests.id, claim: whatsappTests.claim, phoneId: whatsappTests.phoneId })
    .from(whatsappTests)
    .where(and(inArray(whatsappTests.claim, claims), eq(whatsappTests.status, "sending")))) {
    const r = byClaim.get(test.claim!)!;
    await tx
      .update(whatsappTests)
      .set({ status: r.outcome === "sent" ? "sent" : "failed", error: r.outcome === "sent" ? null : testError(r) })
      .where(eq(whatsappTests.id, test.id));
    await countTaken(tx, r);
  }

  // A number is still this claim's while it is being sent, or was given up on as interrupted.
  const mine = and(
    inArray(campaignRecipients.queuedUuid, claims),
    or(
      eq(campaignRecipients.status, "sending"),
      and(eq(campaignRecipients.status, "failed"), sql`${campaignRecipients.error} LIKE ${INTERRUPTED_LIKE}`),
    ),
  );
  const found = await tx
    .selectDistinct({ campaignId: campaignRecipients.campaignId })
    .from(campaignRecipients)
    .where(mine);
  if (found.length === 0) return [];
  const ids = found.map((f) => f.campaignId);
  // Campaigns first, then their numbers: the order a person's own changes lock them in.
  await tx.select({ id: campaigns.id }).from(campaigns).where(inArray(campaigns.id, ids)).orderBy(asc(campaigns.id)).for("update");
  const numbers = await tx.select().from(campaignRecipients).where(mine).orderBy(asc(campaignRecipients.queuedAt));
  const centers = new Set<string>();
  for (const n of numbers) {
    const r = byClaim.get(n.queuedUuid!)!;
    const total = partCount((await attachmentsOf(tx, n.campaignId)).length);
    const partsSent = Math.min(total, n.partsSent + r.taken);
    let set = numberAfter(r, partsSent, total, now);
    // One already given up on stays so (its campaign may be over), but it is now sure nothing more went.
    if (set.status === "pending" && (n.status === "failed" || (r.outcome === "notSent" && n.attempts >= MAX_ATTEMPTS))) {
      set = { status: "failed", error: refusedError("it could not be sent", partsSent, total) };
    }
    await tx.update(campaignRecipients).set({ ...set, partsSent, lastCheckedAt: now }).where(eq(campaignRecipients.id, n.id));
    centers.add(n.centerId);
    await countTaken(tx, r);
    if (r.outcome === "fileFailed") {
      await pauseSendingCampaigns(tx, n.centerId, "fileFailed", { campaignId: n.campaignId });
    }
    const phone = phones.find((p) => p.id === n.phoneId);
    if (phone) await countRefusal(tx, phone, r);
  }
  await skipIfCancelled(tx, ids);
  await finishCampaigns(tx, ids, now);
  return [...centers];
}

function numberAfter(r: ResultReport, partsSent: number, total: number, now: Date): Partial<typeof campaignRecipients.$inferInsert> {
  const error = (r.error ?? "").trim().slice(0, 300) || "WhatsApp refused it";
  switch (r.outcome) {
    case "sent":
      return { status: "sent", error: null, sentAt: now };
    case "failed":
      return { status: "failed", error: refusedError(error, partsSent, total) };
    case "noWhatsApp":
      return { status: "failed", error: refusedError(NOT_ON_WHATSAPP, partsSent, total) };
    case "unsure":
      return { status: "failed", error: unsureError(error, partsSent, total) };
    // Nothing more reached this number, so any phone may carry on with it.
    case "notSent":
    case "restricted":
    case "fileFailed":
      return { status: "pending", error: null, queuedUuid: null, queuedAt: null, phoneId: null };
  }
}

const testError = (r: ResultReport): string =>
  r.outcome === "noWhatsApp" ? NOT_ON_WHATSAPP : r.outcome === "fileFailed" ? MISSING_FILE : (r.error ?? "").trim().slice(0, 300) || r.outcome;

/** A claim that wasn't used up counts only the messages that went. */
async function countTaken(tx: Executor, r: ResultReport): Promise<void> {
  if (r.outcome !== "notSent" && r.outcome !== "restricted" && r.outcome !== "fileFailed") return;
  if (r.taken === 0) await tx.delete(phoneSends).where(eq(phoneSends.id, r.claim));
  else await tx.update(phoneSends).set({ messages: r.taken }).where(eq(phoneSends.id, r.claim));
}

/** Messages in a row that WhatsApp refused or never confirmed stop the phone; so does WhatsApp restricting it. The other phones carry on. */
async function countRefusal(tx: Executor, phone: Phone, r: ResultReport): Promise<void> {
  const bad = r.outcome === "failed" || r.outcome === "unsure";
  const refusals = r.outcome === "sent" ? 0 : bad ? phone.refusals + 1 : phone.refusals;
  const stopReason = r.outcome === "restricted" ? "restricted" : refusals >= REFUSALS_STOP ? "refused" : phone.stopReason;
  if (refusals === phone.refusals && stopReason === phone.stopReason) return;
  await tx.update(whatsappPhones).set({ refusals, stopReason }).where(eq(whatsappPhones.id, phone.id));
  if (stopReason && !phone.stopReason) {
    await recordActivity(tx, {
      actor: null,
      centerId: phone.centerId,
      action: "whatsapp_phone.autoStop",
      entity: "whatsapp_phone",
      entityId: phone.id,
      details: { name: phone.label, why: stopReason },
    });
  }
  phone.refusals = refusals;
  phone.stopReason = stopReason;
}

/** The claims still in the computer's hands stay; those it doesn't know never reached it. */
async function settleClaims(tx: Executor, phones: Phone[], known: string[], now: Date): Promise<void> {
  if (phones.length === 0) return;
  const mine = phones.map((p) => p.id);
  if (known.length > 0) {
    await tx
      .update(campaignRecipients)
      .set({ lastCheckedAt: now })
      .where(and(inArray(campaignRecipients.queuedUuid, known), eq(campaignRecipients.status, "sending")));
  }
  const lost = await tx
    .select({ id: campaignRecipients.id, campaignId: campaignRecipients.campaignId, claim: campaignRecipients.queuedUuid })
    .from(campaignRecipients)
    .where(
      and(
        eq(campaignRecipients.status, "sending"),
        inArray(campaignRecipients.phoneId, mine),
        known.length > 0 ? notInArray(campaignRecipients.queuedUuid, known) : undefined,
      ),
    );
  if (lost.length > 0) {
    await tx
      .update(campaignRecipients)
      .set({ status: "pending", queuedUuid: null, queuedAt: null, phoneId: null })
      .where(and(inArray(campaignRecipients.id, lost.map((l) => l.id)), eq(campaignRecipients.status, "sending")));
    await skipIfCancelled(tx, [...new Set(lost.map((l) => l.campaignId))]);
  }
  const lostTests = and(
    eq(whatsappTests.status, "sending"),
    inArray(whatsappTests.phoneId, mine),
    known.length > 0 ? notInArray(whatsappTests.claim, known) : undefined,
  );
  const tests = await tx.select({ claim: whatsappTests.claim }).from(whatsappTests).where(lostTests);
  if (tests.length > 0) await tx.update(whatsappTests).set({ status: "pending", claim: null, phoneId: null }).where(lostTests);
  const unused = [...lost, ...tests].flatMap((l) => (l.claim ? [l.claim] : []));
  if (unused.length > 0) await tx.delete(phoneSends).where(inArray(phoneSends.id, unused));
}

/** When the phone may next take a number: its pace, its day's limit and its hours. */
function dueAt(phone: Phone, left: number, now: Date): Date {
  const today = cairoDate(now);
  if (left <= 0) return new Date(cairoDayStart(addDays(today, 1)).getTime() + phone.fromMinute * 60_000);
  const minute = cairoMinute(now);
  if (minute < phone.fromMinute) return new Date(now.getTime() + (phone.fromMinute - minute) * 60_000);
  if (minute >= phone.toMinute) return new Date(now.getTime() + (1440 - minute + phone.fromMinute) * 60_000);
  return phone.nextAt && phone.nextAt > now ? phone.nextAt : now;
}

/** The branch's sending campaigns this phone may send for. */
const campaignsFor = (tx: Executor, phone: Phone) =>
  and(
    eq(campaigns.centerId, phone.centerId),
    eq(campaigns.status, "sending"),
    or(
      eq(campaigns.allPhones, true),
      exists(
        tx
          .select({ one: sql`1` })
          .from(campaignPhones)
          .where(and(eq(campaignPhones.campaignId, campaigns.id), eq(campaignPhones.phoneId, phone.id))),
      ),
    ),
  );

async function hasWork(tx: Executor, phone: Phone): Promise<boolean> {
  const [row] = await tx
    .select({ id: campaignRecipients.id })
    .from(campaignRecipients)
    .innerJoin(campaigns, eq(campaigns.id, campaignRecipients.campaignId))
    .where(and(campaignsFor(tx, phone), eq(campaignRecipients.status, "pending")))
    .limit(1);
  return !!row;
}

async function recordClaim(tx: Executor, phone: Phone, claim: string, messages: number, now: Date): Promise<void> {
  await tx.insert(phoneSends).values({ id: claim, centerId: phone.centerId, phoneId: phone.id, messages, at: now });
}

/** The next number in line: the campaign started first, in its uploaded order. */
async function claimNumber(tx: Executor, phone: Phone, left: number, now: Date): Promise<SyncJob | null> {
  const [next] = await tx
    .select({
      id: campaignRecipients.id,
      campaignId: campaignRecipients.campaignId,
      mobile: campaignRecipients.mobile,
      name: campaignRecipients.name,
      partsSent: campaignRecipients.partsSent,
      message: campaigns.message,
    })
    .from(campaignRecipients)
    .innerJoin(campaigns, eq(campaigns.id, campaignRecipients.campaignId))
    .where(and(campaignsFor(tx, phone), eq(campaignRecipients.status, "pending")))
    .orderBy(asc(campaigns.startedAt), asc(campaigns.id), asc(campaignRecipients.position), asc(campaignRecipients.id))
    .limit(1)
    .for("update", { of: campaignRecipients, skipLocked: true });
  if (!next) return null;
  const all = campaignParts(personalize(next.message, next.name), await attachmentsOf(tx, next.campaignId));
  const parts = all.slice(Math.min(next.partsSent, all.length - 1));
  // A number's messages all go on the same day.
  if (parts.length > left) return null;
  const claim = randomUUID();
  await tx
    .update(campaignRecipients)
    .set({
      status: "sending",
      queuedUuid: claim,
      queuedAt: now,
      lastCheckedAt: now,
      phoneId: phone.id,
      attempts: sql`${campaignRecipients.attempts} + 1`,
    })
    .where(eq(campaignRecipients.id, next.id));
  await recordClaim(tx, phone, claim, parts.length, now);
  return { claim, phoneId: phone.id, mobile: next.mobile, parts };
}

/** A test someone is waiting for goes ahead of the campaigns, at any hour; it counts like the rest. */
async function claimTest(tx: Executor, phone: Phone, left: number, now: Date): Promise<SyncJob | null> {
  if (left <= 0) return null;
  const fresh = new Date(now.getTime() - TEST_WAIT_MS);
  await tx
    .update(whatsappTests)
    .set({ status: "failed" })
    .where(and(eq(whatsappTests.centerId, phone.centerId), eq(whatsappTests.status, "pending"), lt(whatsappTests.createdAt, fresh)));
  const [test] = await tx
    .select()
    .from(whatsappTests)
    .where(and(eq(whatsappTests.centerId, phone.centerId), eq(whatsappTests.status, "pending"), isNull(whatsappTests.claim)))
    .orderBy(asc(whatsappTests.createdAt), asc(whatsappTests.id))
    .limit(1)
    .for("update", { skipLocked: true });
  if (!test) return null;
  const parts = campaignParts(personalize(test.message, TEST_NAME), test.attachments);
  if (parts.length > left) return null;
  const claim = randomUUID();
  await tx.update(whatsappTests).set({ status: "sending", claim, phoneId: phone.id }).where(eq(whatsappTests.id, test.id));
  await recordClaim(tx, phone, claim, parts.length, now);
  return { claim, phoneId: phone.id, mobile: test.mobile, parts };
}

