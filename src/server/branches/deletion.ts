import { timingSafeEqual } from "node:crypto";
import { and, asc, eq, isNotNull, isNull, lte, or, sql } from "drizzle-orm";
import { z } from "zod";
import { activityLog, centers, session, user } from "@/db/schema";
import type { Db } from "@/db/types";
import { ForbiddenError, NotFoundError, ValidationError } from "@/lib/errors";
import { canManageBranches } from "@/lib/roles";
import { recordActivity } from "../activity";
import type { Actor } from "../actor";
import { pauseSendingCampaigns } from "../campaigns/auto-pause";
import { isUuid } from "../scope";
import { parseInput } from "../validate";
import { BRANCH_TABLES, branchCounts } from "./registry";

export const UNDO_DAYS = 7;
const DAY_MS = 24 * 60 * 60 * 1000;
export const BRANCH_DELETED_REASON = "branch-deleted";

const deleteSchema = z.object({ confirmName: z.string("confirmName").trim() });

function assertCanManage(actor: Actor): void {
  if (!canManageBranches(actor)) throw new ForbiddenError();
}

/**
 * Hides a branch at once: its users are banned and signed out, its sending campaigns pause;
 * the data waits out the undo window.
 */
export async function deleteBranch(db: Db, actor: Actor, id: string, input: unknown): Promise<void> {
  assertCanManage(actor);
  if (!isUuid(id)) throw new NotFoundError();
  const { confirmName } = parseInput(deleteSchema, input);
  await db.transaction(async (tx) => {
    const [center] = await tx
      .select({ id: centers.id, name: centers.name, code: centers.code })
      .from(centers)
      .where(and(eq(centers.id, id), isNull(centers.deletedAt)))
      .for("update");
    if (!center) throw new NotFoundError();
    if (confirmName !== center.name) {
      throw new ValidationError("invalid", { confirmName: { code: "confirmName" } });
    }
    const counts = await branchCounts(tx, id);
    const now = new Date();
    await tx
      .update(centers)
      .set({
        deletedAt: now,
        deletedBy: actor.userId,
        purgeAfter: new Date(now.getTime() + UNDO_DAYS * DAY_MS),
      })
      .where(eq(centers.id, id));
    await tx
      .update(user)
      .set({ banned: true, banReason: BRANCH_DELETED_REASON, banExpires: null })
      .where(and(eq(user.centerId, id), or(isNull(user.banned), eq(user.banned, false))));
    await tx.delete(session).where(
      sql`${session.userId} IN (SELECT ${user.id} FROM ${user} WHERE ${user.centerId} = ${id})`,
    );
    // Its campaigns stop sending; a restore leaves them paused, for a person to resume.
    await pauseSendingCampaigns(tx, id, "branchDeleted", { actor });
    await recordActivity(tx, {
      actor,
      centerId: id,
      action: "branch.delete",
      entity: "branch",
      entityId: id,
      details: { name: center.name, code: center.code, counts },
    });
  });
}

export type DeletedBranch = {
  id: string;
  name: string;
  nameEn: string | null;
  deletedAt: Date;
  purgeAfter: Date;
};

export async function listDeletedBranches(db: Db, actor: Actor): Promise<DeletedBranch[]> {
  assertCanManage(actor);
  const rows = await db
    .select({
      id: centers.id,
      name: centers.name,
      nameEn: centers.nameEn,
      deletedAt: centers.deletedAt,
      purgeAfter: centers.purgeAfter,
    })
    .from(centers)
    .where(and(isNotNull(centers.deletedAt), isNotNull(centers.purgeAfter)))
    .orderBy(asc(centers.purgeAfter));
  return rows as DeletedBranch[];
}

/** Undoes a deletion inside the window; unbans only the accounts the deletion banned. */
export async function restoreBranch(db: Db, actor: Actor, id: string, now: Date = new Date()): Promise<void> {
  assertCanManage(actor);
  if (!isUuid(id)) throw new NotFoundError();
  await db.transaction(async (tx) => {
    const [center] = await tx
      .select({ name: centers.name, code: centers.code, purgeAfter: centers.purgeAfter })
      .from(centers)
      .where(and(eq(centers.id, id), isNotNull(centers.deletedAt)))
      .for("update");
    if (!center || !center.purgeAfter) throw new NotFoundError();
    if (now >= center.purgeAfter) throw new ValidationError("undoExpired");
    await tx
      .update(centers)
      .set({ deletedAt: null, deletedBy: null, purgeAfter: null })
      .where(eq(centers.id, id));
    await tx
      .update(user)
      .set({ banned: false, banReason: null, banExpires: null })
      .where(and(eq(user.centerId, id), eq(user.banReason, BRANCH_DELETED_REASON)));
    await recordActivity(tx, {
      actor,
      centerId: id,
      action: "branch.restore",
      entity: "branch",
      entityId: id,
      details: { name: center.name, code: center.code },
    });
  });
}

/**
 * System job (no actor): erases every branch whose undo window has ended, each in its
 * own transaction. Leaves one `branch.purge` log row per branch; running again does nothing.
 */
export async function purgeDeletedBranches(
  db: Db,
  now: Date = new Date(),
): Promise<{ purged: { id: string; name: string }[] }> {
  const due = await db
    .select({ id: centers.id })
    .from(centers)
    .where(and(isNotNull(centers.purgeAfter), lte(centers.purgeAfter, now)))
    .orderBy(asc(centers.purgeAfter));
  const purged: { id: string; name: string }[] = [];
  for (const { id } of due) {
    const result = await db.transaction(async (tx) => {
      // Re-check under a lock: a concurrent run or an undo may have got there first.
      const [center] = await tx
        .select({ id: centers.id, name: centers.name, code: centers.code })
        .from(centers)
        .where(and(eq(centers.id, id), isNotNull(centers.purgeAfter), lte(centers.purgeAfter, now)))
        .for("update");
      if (!center) return null;
      const counts = await branchCounts(tx, id);
      for (const t of BRANCH_TABLES) {
        await tx.delete(t.table).where(eq(t.centerColumn, id));
      }
      // Sessions, accounts and permissions cascade from the user row.
      await tx.delete(user).where(eq(user.centerId, id));
      await tx.insert(activityLog).values({
        centerId: null,
        userId: null,
        action: "branch.purge",
        entity: "branch",
        entityId: id,
        details: { name: center.name, code: center.code, counts },
      });
      await tx.delete(centers).where(eq(centers.id, id));
      return { id: center.id, name: center.name };
    });
    if (result) purged.push(result);
  }
  return { purged };
}

/** Constant-time check of `Authorization: Bearer <secret>`; false when the secret is unset or too short. */
export function isCronAuthorized(header: string | null, secret: string | undefined): boolean {
  if (!secret || secret.length < 16 || header === null) return false;
  const expected = Buffer.from(`Bearer ${secret}`);
  const given = Buffer.from(header);
  if (given.length !== expected.length) return false;
  return timingSafeEqual(given, expected);
}
