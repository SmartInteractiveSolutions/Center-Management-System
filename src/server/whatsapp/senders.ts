import "server-only";
import { createHash, randomBytes } from "node:crypto";
import { asc, eq } from "drizzle-orm";
import { z } from "zod";
import { whatsappPhones, whatsappSenders } from "@/db/schema";
import type { Db } from "@/db/types";
import { ForbiddenError, NotFoundError } from "@/lib/errors";
import { canManageBranches } from "@/lib/roles";
import { SENDER_NAME_MAX } from "@/lib/whatsapp/phones";
import { recordActivity } from "../activity";
import type { Actor } from "../actor";
import { interruptPhone } from "../campaigns/settle";
import { isUuid } from "../scope";
import { parseInput } from "../validate";

/**
 * The computers that keep the centre's WhatsApp phones connected: each runs the Saqr desktop app
 * and holds a key of its own, shown once when it is made. Only the developer and the owner add
 * or remove one.
 */

export type SenderView = { id: string; name: string; appVersion: string | null; lastSeenAt: Date | null; phones: number };

const hashToken = (token: string) => createHash("sha256").update(token).digest("hex");

export function assertManagesPhones(actor: Actor): void {
  if (!canManageBranches(actor)) throw new ForbiddenError();
}

const nameSchema = z.object({ name: z.string("required").trim().min(1, "required").max(SENDER_NAME_MAX, "tooLong") });

export async function listSenders(db: Db, actor: Actor): Promise<SenderView[]> {
  assertManagesPhones(actor);
  const rows = await db.select().from(whatsappSenders).orderBy(asc(whatsappSenders.createdAt), asc(whatsappSenders.id));
  const phones = await db.select({ senderId: whatsappPhones.senderId }).from(whatsappPhones);
  return rows.map((s) => ({
    id: s.id,
    name: s.name,
    appVersion: s.appVersion,
    lastSeenAt: s.lastSeenAt,
    phones: phones.filter((p) => p.senderId === s.id).length,
  }));
}

/** Makes this computer a sender. The key is returned this once and only its hash is kept. */
export async function createSender(db: Db, actor: Actor, input: { name?: unknown }): Promise<{ id: string; token: string }> {
  assertManagesPhones(actor);
  const { name } = parseInput(nameSchema, input, { maxLengths: { name: SENDER_NAME_MAX } });
  const token = randomBytes(32).toString("base64url");
  return db.transaction(async (tx) => {
    const [row] = await tx
      .insert(whatsappSenders)
      .values({ name, tokenHash: hashToken(token), createdBy: actor.userId })
      .returning({ id: whatsappSenders.id });
    await recordActivity(tx, {
      actor,
      centerId: null,
      action: "whatsapp_sender.create",
      entity: "whatsapp_sender",
      entityId: row.id,
      details: { name },
    });
    return { id: row.id, token };
  });
}

/** Removes a computer: its key stops working, and its phones must be linked again on another one. */
export async function removeSender(db: Db, actor: Actor, id: string): Promise<void> {
  assertManagesPhones(actor);
  if (!isUuid(id)) throw new NotFoundError();
  await db.transaction(async (tx) => {
    const [row] = await tx
      .select({ name: whatsappSenders.name })
      .from(whatsappSenders)
      .where(eq(whatsappSenders.id, id))
      .for("update");
    if (!row) throw new NotFoundError();
    const phones = await tx
      .update(whatsappPhones)
      .set({ state: "unlinked", senderId: null, qr: null })
      .where(eq(whatsappPhones.senderId, id))
      .returning({ id: whatsappPhones.id });
    for (const phone of phones) await interruptPhone(tx, phone.id, new Date());
    await tx.delete(whatsappSenders).where(eq(whatsappSenders.id, id));
    await recordActivity(tx, {
      actor,
      centerId: null,
      action: "whatsapp_sender.delete",
      entity: "whatsapp_sender",
      entityId: id,
      details: { name: row.name, phones: phones.length },
    });
  });
}

/** The computer whose key the request carries, or null. */
export async function senderByKey(db: Db, authorization: string | null): Promise<{ id: string } | null> {
  const token = /^Bearer ([A-Za-z0-9_-]{43})$/.exec(authorization ?? "")?.[1];
  if (!token) return null;
  const [row] = await db
    .select({ id: whatsappSenders.id })
    .from(whatsappSenders)
    .where(eq(whatsappSenders.tokenHash, hashToken(token)));
  return row ?? null;
}
