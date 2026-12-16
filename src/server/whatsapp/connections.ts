import "server-only";
import { and, eq, isNull } from "drizzle-orm";
import { z } from "zod";
import { centers, whatsappConnections } from "@/db/schema";
import type { Db, Executor } from "@/db/types";
import { toWesternDigits } from "@/lib/digits";
import { ForbiddenError, NotFoundError, ValidationError } from "@/lib/errors";
import { canManageBranches } from "@/lib/roles";
import { recordActivity } from "../activity";
import { logServerError } from "../log";
import type { Actor } from "../actor";
import { openSecret, sealSecret } from "../crypto/secret-box";
import { isUuid, type CenterScope } from "../scope";
import { parseInput } from "../validate";
import { createHypersender, type Hypersender } from "./hypersender";

/**
 * A branch's WhatsApp (Hypersender) connection. Only the developer and the owner manage it
 * (the Branches rule: it lives on the Branches page); managers and staff never. The token is
 * sealed before it is stored and never comes back out: not to the browser, not in errors, not
 * in the log.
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
  if (!canManageBranches(actor)) throw new ForbiddenError();
}

/**
 * The branch must exist and not be deleted, or it reads as not found. Only the all-branches
 * roles get here, and they reach every branch whichever one their switcher is on (as on the
 * Branches page), so the scope is not consulted.
 */
async function assertBranch(ex: Executor, centerId: string): Promise<void> {
  if (!isUuid(centerId)) throw new NotFoundError();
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
  await assertBranch(db, centerId);
  const [row] = await db
    .select({ instanceId: whatsappConnections.instanceId, perMinute: whatsappConnections.perMinute })
    .from(whatsappConnections)
    .where(eq(whatsappConnections.centerId, centerId));
  return row ? { instanceId: row.instanceId, perMinute: row.perMinute, hasToken: true } : null;
}

/** Every branch's connection without its token, keyed by branch id; a branch with none is absent. */
export async function listWhatsAppConnections(
  db: Db,
  actor: Actor,
): Promise<Map<string, WhatsAppConnectionView>> {
  assertCanManage(actor);
  const rows = await db
    .select({
      centerId: whatsappConnections.centerId,
      instanceId: whatsappConnections.instanceId,
      perMinute: whatsappConnections.perMinute,
    })
    .from(whatsappConnections);
  return new Map(
    rows.map((r) => [r.centerId, { instanceId: r.instanceId, perMinute: r.perMinute, hasToken: true as const }]),
  );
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
    await assertBranch(tx, centerId);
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
    await assertBranch(tx, centerId);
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
  await assertBranch(db, centerId);
  const sender = await loadSender(db, centerId, deps);
  if (!sender) return false;
  return (await sender.client.checkConnection()) === "ok";
}

/** What every call answers when the stored token can't be opened: WhatsApp refusing it. */
const UNREADABLE_TOKEN = "the saved WhatsApp token can't be read; save it again";

/**
 * A client for a token that can't be opened (the sealing key changed, or the stored value is
 * damaged): it never calls WhatsApp and answers every call as a refused token (401), so the
 * worker pauses with `whatsappAuth` and the owner saves the token again.
 */
const unreadableTokenClient: Hypersender = {
  sendText: async () => ({ ok: false, retry: false, auth: true, error: UNREADABLE_TOKEN }),
  sendMedia: async () => ({ ok: false, retry: false, auth: true, error: UNREADABLE_TOKEN }),
  queuedResult: async () => ({ state: "auth" }),
  checkConnection: async () => "auth",
};

/**
 * The branch's Hypersender client and pace, for the campaign worker (server-internal: no
 * actor). Null when the branch has no connection. A token that can't be opened is logged
 * (never the sealed value or the error's text) and reads as a refused token.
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
  let token: string;
  try {
    token = openSecret(row.tokenCipher);
  } catch {
    logServerError("whatsapp connection", new Error(`the token of branch ${centerId} can't be opened`));
    return { client: unreadableTokenClient, perMinute: row.perMinute };
  }
  const client = createHypersender({ instanceId: row.instanceId, token, fetch: deps?.fetch, timeoutMs: deps?.timeoutMs });
  return { client, perMinute: row.perMinute };
}
