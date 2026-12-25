import "server-only";
import { and, asc, eq, gte, inArray, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import { centers, phoneSends, whatsappPhones, whatsappSenders, type PhoneState, type PhoneStopReason } from "@/db/schema";
import type { Db, Executor } from "@/db/types";
import { cairoDate, cairoDayStart, cairoMinute } from "@/lib/cairo-today";
import { toWesternDigits } from "@/lib/digits";
import { NotFoundError, ValidationError } from "@/lib/errors";
import { LINK_MS, PHONE_LABEL_MAX, PHONE_LIMITS, phoneBlock, type CampaignPhone, type PhoneBlock } from "@/lib/whatsapp/phones";
import { recordActivity } from "../activity";
import type { Actor } from "../actor";
import { interruptPhone } from "../campaigns/settle";
import { isUuid } from "../scope";
import { parseInput } from "../validate";
import { assertManagesPhones } from "./senders";

/**
 * The WhatsApp numbers each branch sends from. Only the developer and the owner manage them, in
 * every branch whichever one their switcher is on (as on the Branches page).
 */

export type PhoneView = {
  id: string;
  centerId: string;
  centerName: string;
  centerNameEn: string | null;
  senderId: string | null;
  label: string;
  mobile: string | null;
  state: PhoneState;
  enabled: boolean;
  stopReason: PhoneStopReason | null;
  block: PhoneBlock | null;
  perDay: number;
  perMinute: number;
  fromMinute: number;
  toMinute: number;
  sentToday: number;
  /** The code to scan while linking; null till the computer has fetched one. */
  qr: string | null;
  linkUntil: Date | null;
  duplicate: boolean;
};

const digits = (v: unknown) => (typeof v === "string" ? toWesternDigits(v).trim() : v);
const whole = (range: { min: number; max: number }, message: "perDayRange" | "perMinuteRange") =>
  z.preprocess(
    (v) => (digits(v) === "" ? undefined : digits(v)),
    z.coerce.number("invalidNumber").int("invalidNumber").min(range.min, message).max(range.max, message),
  );
const minute = z.number("invalid").int("invalid").min(0, "invalid").max(1440, "invalid");
const label = z.string("required").trim().min(1, "required").max(PHONE_LABEL_MAX, "tooLong");

const settingsSchema = z
  .object({
    label,
    perDay: whole(PHONE_LIMITS.perDay, "perDayRange"),
    perMinute: whole(PHONE_LIMITS.perMinute, "perMinuteRange"),
    fromMinute: minute,
    toMinute: minute,
  })
  .refine((v) => v.fromMinute < v.toMinute, { path: ["toMinute"], message: "hoursOrder" });

/** The messages each phone was handed since the Cairo day began. */
export async function sentTodayBy(ex: Executor, phoneIds: string[], now: Date): Promise<Map<string, number>> {
  if (phoneIds.length === 0) return new Map();
  const rows = await ex
    .select({ phoneId: phoneSends.phoneId, n: sql<number>`sum(${phoneSends.messages})::int` })
    .from(phoneSends)
    .where(and(inArray(phoneSends.phoneId, phoneIds), gte(phoneSends.at, cairoDayStart(cairoDate(now)))))
    .groupBy(phoneSends.phoneId);
  return new Map(rows.map((r) => [r.phoneId, Number(r.n)]));
}

const columns = {
  id: whatsappPhones.id,
  centerId: whatsappPhones.centerId,
  senderId: whatsappPhones.senderId,
  label: whatsappPhones.label,
  mobile: whatsappPhones.mobile,
  state: whatsappPhones.state,
  enabled: whatsappPhones.enabled,
  stopReason: whatsappPhones.stopReason,
  perDay: whatsappPhones.perDay,
  perMinute: whatsappPhones.perMinute,
  fromMinute: whatsappPhones.fromMinute,
  toMinute: whatsappPhones.toMinute,
  qr: whatsappPhones.qr,
  linkUntil: whatsappPhones.linkUntil,
  duplicate: whatsappPhones.duplicate,
  seenAt: whatsappSenders.lastSeenAt,
};

/** Every phone, by branch and then in the order they were added. */
export async function listPhones(db: Db, actor: Actor, now: Date = new Date()): Promise<PhoneView[]> {
  assertManagesPhones(actor);
  const rows = await db
    .select({ ...columns, centerName: centers.name, centerNameEn: centers.nameEn })
    .from(whatsappPhones)
    .innerJoin(centers, eq(centers.id, whatsappPhones.centerId))
    .leftJoin(whatsappSenders, eq(whatsappSenders.id, whatsappPhones.senderId))
    .where(isNull(centers.deletedAt))
    .orderBy(asc(centers.name), asc(whatsappPhones.createdAt), asc(whatsappPhones.id));
  const sent = await sentTodayBy(db, rows.map((r) => r.id), now);
  const at = cairoMinute(now);
  return rows.map(({ seenAt, ...p }) => {
    const sentToday = sent.get(p.id) ?? 0;
    // A code nobody scanned in time is over, even before the computer says so.
    const over = p.state === "linking" && (!p.linkUntil || p.linkUntil <= now);
    const state: PhoneState = over ? "unlinked" : p.state;
    return {
      ...p,
      state,
      qr: state === "linking" ? p.qr : null,
      sentToday,
      block: phoneBlock({ ...p, state, sentToday, seenAt }, now, at),
    };
  });
}

/** A branch's phones for its campaign pages. The caller checks who may see them. */
export async function branchPhones(db: Executor, centerId: string, now: Date = new Date()): Promise<CampaignPhone[]> {
  if (!isUuid(centerId)) return [];
  const rows = await db
    .select(columns)
    .from(whatsappPhones)
    .leftJoin(whatsappSenders, eq(whatsappSenders.id, whatsappPhones.senderId))
    .where(eq(whatsappPhones.centerId, centerId))
    .orderBy(asc(whatsappPhones.createdAt), asc(whatsappPhones.id));
  const sent = await sentTodayBy(db, rows.map((r) => r.id), now);
  const at = cairoMinute(now);
  return rows.map((p) => {
    const sentToday = sent.get(p.id) ?? 0;
    return {
      id: p.id,
      label: p.label,
      mobile: p.mobile,
      block: phoneBlock({ ...p, sentToday }, now, at),
      stopReason: p.stopReason,
      sentToday,
      perDay: p.perDay,
      perMinute: p.perMinute,
      fromMinute: p.fromMinute,
      toMinute: p.toMinute,
    };
  });
}

/** Adds a phone to a branch and starts linking it on the given computer: its QR code follows. */
export async function createPhone(
  db: Db,
  actor: Actor,
  input: { centerId?: unknown; senderId?: unknown; label?: unknown },
  now: Date = new Date(),
): Promise<{ id: string }> {
  assertManagesPhones(actor);
  const data = parseInput(z.object({ label }), { label: input.label }, { maxLengths: { label: PHONE_LABEL_MAX } });
  const { centerId, senderId } = input;
  if (typeof centerId !== "string" || !isUuid(centerId)) throw new ValidationError("invalid", { centerId: { code: "required" } });
  return db.transaction(async (tx) => {
    const [center] = await tx
      .select({ id: centers.id })
      .from(centers)
      .where(and(eq(centers.id, centerId), isNull(centers.deletedAt)));
    if (!center) throw new NotFoundError();
    const [row] = await tx
      .insert(whatsappPhones)
      .values({
        centerId,
        senderId: await senderOr(tx, senderId),
        label: data.label,
        state: "linking",
        linkUntil: new Date(now.getTime() + LINK_MS),
      })
      .returning({ id: whatsappPhones.id });
    await recordActivity(tx, {
      actor,
      centerId,
      action: "whatsapp_phone.create",
      entity: "whatsapp_phone",
      entityId: row.id,
      details: { name: data.label },
    });
    return row;
  });
}

/** The computer to link on, which must exist. */
async function senderOr(tx: Executor, senderId: unknown): Promise<string> {
  if (typeof senderId !== "string" || !isUuid(senderId)) throw new ValidationError("noSender");
  const [row] = await tx.select({ id: whatsappSenders.id }).from(whatsappSenders).where(eq(whatsappSenders.id, senderId));
  if (!row) throw new ValidationError("noSender");
  return row.id;
}

async function lockPhone(tx: Executor, id: string) {
  if (!isUuid(id)) throw new NotFoundError();
  const [row] = await tx.select().from(whatsappPhones).where(eq(whatsappPhones.id, id)).for("update");
  if (!row) throw new NotFoundError();
  return row;
}

/** Links a phone again (or for the first time, when its code ran out): the old link is dropped. */
export async function relinkPhone(db: Db, actor: Actor, id: string, senderId: unknown, now: Date = new Date()): Promise<void> {
  assertManagesPhones(actor);
  await db.transaction(async (tx) => {
    const phone = await lockPhone(tx, id);
    const sender = await senderOr(tx, senderId);
    if (sender !== phone.senderId) await interruptPhone(tx, id, now);
    await tx
      .update(whatsappPhones)
      .set({
        senderId: sender,
        state: "linking",
        qr: null,
        linkUntil: new Date(now.getTime() + LINK_MS),
        duplicate: false,
      })
      .where(eq(whatsappPhones.id, id));
    await recordActivity(tx, {
      actor,
      centerId: phone.centerId,
      action: "whatsapp_phone.link",
      entity: "whatsapp_phone",
      entityId: id,
      details: { name: phone.label },
    });
  });
}

/** A phone's name, limits and hours. */
export async function updatePhone(
  db: Db,
  actor: Actor,
  id: string,
  input: { label?: unknown; perDay?: unknown; perMinute?: unknown; fromMinute?: unknown; toMinute?: unknown },
): Promise<void> {
  assertManagesPhones(actor);
  const data = parseInput(settingsSchema, input, { maxLengths: { label: PHONE_LABEL_MAX } });
  await db.transaction(async (tx) => {
    const phone = await lockPhone(tx, id);
    // A new speed counts from now, not from the old one's wait.
    const nextAt = data.perMinute === phone.perMinute ? phone.nextAt : null;
    await tx.update(whatsappPhones).set({ ...data, nextAt }).where(eq(whatsappPhones.id, id));
    await recordActivity(tx, {
      actor,
      centerId: phone.centerId,
      action: "whatsapp_phone.update",
      entity: "whatsapp_phone",
      entityId: id,
      details: { name: data.label, perDay: data.perDay, perMinute: data.perMinute },
    });
  });
}

/** Turns a phone's sending on or off. On also clears why it stopped by itself. */
export async function setPhoneEnabled(db: Db, actor: Actor, id: string, enabled: boolean): Promise<void> {
  assertManagesPhones(actor);
  await db.transaction(async (tx) => {
    const phone = await lockPhone(tx, id);
    await tx
      .update(whatsappPhones)
      .set(enabled ? { enabled, stopReason: null, refusals: 0 } : { enabled })
      .where(eq(whatsappPhones.id, id));
    await recordActivity(tx, {
      actor,
      centerId: phone.centerId,
      action: "whatsapp_phone.update",
      entity: "whatsapp_phone",
      entityId: id,
      details: { name: phone.label, enabled },
    });
  });
}

/** Removes a phone; its computer logs it out of WhatsApp when it next checks in. */
export async function removePhone(db: Db, actor: Actor, id: string): Promise<void> {
  assertManagesPhones(actor);
  await db.transaction(async (tx) => {
    const phone = await lockPhone(tx, id);
    await interruptPhone(tx, id, new Date());
    await tx.delete(whatsappPhones).where(eq(whatsappPhones.id, id));
    await recordActivity(tx, {
      actor,
      centerId: phone.centerId,
      action: "whatsapp_phone.delete",
      entity: "whatsapp_phone",
      entityId: id,
      details: { name: phone.label },
    });
  });
}
