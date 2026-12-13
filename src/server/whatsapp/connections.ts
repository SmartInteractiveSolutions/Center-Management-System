import { and, eq, isNull } from "drizzle-orm";
import { z } from "zod";
import { centers, whatsappConnections } from "@/db/schema";
import type { Db, Executor } from "@/db/types";
import { toWesternDigits } from "@/lib/digits";
import { ForbiddenError, NotFoundError, ValidationError } from "@/lib/errors";
import { canManageWhatsApp } from "@/lib/permissions";
import { isAllCentersRole } from "@/lib/roles";
import { recordActivity } from "../activity";
import type { Actor } from "../actor";
import { openSecret, sealSecret } from "../crypto/secret-box";
import { assertInScope, isUuid, type CenterScope } from "../scope";
import { parseInput } from "../validate";
import { createHypersender, type Hypersender } from "./hypersender";

/**
 * A branch's WhatsApp (Hypersender) connection. The owner, the developer and managers manage
 * it (the Branches rule); staff never, whatever they were granted. The token is sealed before
 * it is stored and never comes back out: not to the browser, not in errors, not in the log.
 */

export type WhatsAppConnectionView = { instanceId: string; perMinute: number; hasToken: true };

const MAX = { token: 500 } as const;

const saveSchema = z.object({
  instanceId: z
    .string("required")
    .trim()
    .min(1, "required")
    .refine((v) => isUuid(v), "instanceIdFormat"),
  // Blank or missing keeps the stored token.
  token: z
    .string("invalid")
    .trim()
    .max(MAX.token, "tooLong")
    .optional()
    .nullable()
    .transform((v) => (v ? v : null)),
  perMinute: z.preprocess(
    (v) => (typeof v === "string" ? toWesternDigits(v).trim() : v),
    z.coerce
      .number("invalidNumber")
      .int("invalidNumber")
      .min(1, "perMinuteRange")
      .max(100, "perMinuteRange"),
  ),
});

function assertCanManage(actor: Actor): void {
  if (!canManageWhatsApp(actor)) throw new ForbiddenError();
}

/**
 * The branch must exist and not be deleted. A manager reaches only their own branch (through
 * their scope); the owner and the developer reach every branch, as on the Branches page,
 * whichever branch their switcher is on. Anything else reads as not found.
 */
async function assertBranch(ex: Executor, actor: Actor, scope: CenterScope, centerId: string): Promise<void> {
  if (!isUuid(centerId)) throw new NotFoundError();
  if (!isAllCentersRole(actor.role)) {
    if (actor.centerId !== centerId) throw new NotFoundError();
    assertInScope(scope, centerId);
  }
  const [row] = await ex
    .select({ id: centers.id })
    .from(centers)
    .where(and(eq(centers.id, centerId), isNull(centers.deletedAt)));
  if (!row) throw new NotFoundError();
}

/** The branch's connection without its token, or null when it has none. */
export async function getWhatsAppConnection(
  db: Db,
  actor: Actor,
  scope: CenterScope,
  centerId: string,
): Promise<WhatsAppConnectionView | null> {
  assertCanManage(actor);
  await assertBranch(db, actor, scope, centerId);
  const [row] = await db
    .select({ instanceId: whatsappConnections.instanceId, perMinute: whatsappConnections.perMinute })
    .from(whatsappConnections)
    .where(eq(whatsappConnections.centerId, centerId));
  return row ? { instanceId: row.instanceId, perMinute: row.perMinute, hasToken: true } : null;
}

/** Saves the connection. The token is required the first time; blank afterwards keeps the old one. */
export async function saveWhatsAppConnection(
  db: Db,
  actor: Actor,
  scope: CenterScope,
  input: { centerId: string; instanceId?: unknown; token?: unknown; perMinute?: unknown },
): Promise<void> {
  assertCanManage(actor);
  const centerId = input.centerId;
  if (!isUuid(centerId)) throw new NotFoundError();
  const data = parseInput(
    saveSchema,
    { instanceId: input.instanceId, token: input.token, perMinute: input.perMinute },
    { maxLengths: MAX },
  );
  await db.transaction(async (tx) => {
    await assertBranch(tx, actor, scope, centerId);
    const [existing] = await tx
      .select({ tokenCipher: whatsappConnections.tokenCipher })
      .from(whatsappConnections)
      .where(eq(whatsappConnections.centerId, centerId))
      .for("update");
    if (!existing && !data.token) {
      throw new ValidationError("invalid", { token: { code: "required" } });
    }
    const tokenCipher = data.token ? sealSecret(data.token) : existing!.tokenCipher;
    const values = { instanceId: data.instanceId, tokenCipher, perMinute: data.perMinute, updatedAt: new Date() };
    await tx
      .insert(whatsappConnections)
      .values({ centerId, ...values })
      .onConflictDoUpdate({ target: whatsappConnections.centerId, set: values });
    await recordActivity(tx, {
      actor,
      centerId,
      action: existing ? "whatsapp_connection.update" : "whatsapp_connection.create",
      entity: "whatsapp_connection",
      entityId: centerId,
      // Never the token: only whether a new one was saved.
      details: { instanceId: data.instanceId, perMinute: data.perMinute, tokenChanged: data.token !== null },
    });
  });
}

/** Disconnects the branch: the row and its sealed token are erased. */
export async function deleteWhatsAppConnection(
  db: Db,
  actor: Actor,
  scope: CenterScope,
  centerId: string,
): Promise<void> {
  assertCanManage(actor);
  await db.transaction(async (tx) => {
    await assertBranch(tx, actor, scope, centerId);
    const [gone] = await tx
      .delete(whatsappConnections)
      .where(eq(whatsappConnections.centerId, centerId))
      .returning({ instanceId: whatsappConnections.instanceId });
    if (!gone) throw new NotFoundError();
    await recordActivity(tx, {
      actor,
      centerId,
      action: "whatsapp_connection.delete",
      entity: "whatsapp_connection",
      entityId: centerId,
      details: { instanceId: gone.instanceId },
    });
  });
}

/** Whether the saved instance and token work. False when the branch has no connection. Read-only. */
export async function testWhatsAppConnection(
  db: Db,
  actor: Actor,
  scope: CenterScope,
  centerId: string,
  deps?: { fetch?: typeof fetch },
): Promise<boolean> {
  assertCanManage(actor);
  await assertBranch(db, actor, scope, centerId);
  const sender = await loadSender(db, centerId, deps);
  if (!sender) return false;
  return sender.client.checkConnection();
}

/**
 * The branch's Hypersender client and pace, for the campaign worker (server-internal: no
 * actor). Null when the branch has no connection.
 */
export async function loadSender(
  db: Db,
  centerId: string,
  deps?: { fetch?: typeof fetch; timeoutMs?: number },
): Promise<{ client: Hypersender; perMinute: number } | null> {
  if (!isUuid(centerId)) return null;
  const [row] = await db
    .select({
      instanceId: whatsappConnections.instanceId,
      tokenCipher: whatsappConnections.tokenCipher,
      perMinute: whatsappConnections.perMinute,
    })
    .from(whatsappConnections)
    .where(eq(whatsappConnections.centerId, centerId));
  if (!row) return null;
  const client = createHypersender({
    instanceId: row.instanceId,
    token: openSecret(row.tokenCipher),
    fetch: deps?.fetch,
    timeoutMs: deps?.timeoutMs,
  });
  return { client, perMinute: row.perMinute };
}
