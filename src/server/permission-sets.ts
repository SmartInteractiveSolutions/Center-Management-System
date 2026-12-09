import { and, asc, count, eq, inArray, isNotNull, isNull, ne, or, sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import { centers, permissionSets, user } from "@/db/schema";
import type { Db, Executor } from "@/db/types";
import { ForbiddenError, NotFoundError, ValidationError } from "@/lib/errors";
import {
  PERMISSIONS,
  canAny,
  canEditPermissionSet,
  canManagePermissionSets,
  grantsWithin,
  normalizeGrants,
  type Permission,
} from "@/lib/permissions";
import { isAllCentersRole } from "@/lib/roles";
import { isUuid } from "@/lib/uuid";
import { recordActivity, type ActivityAction } from "./activity";
import type { Actor } from "./actor";
import { translateDbError } from "./db-errors";
import { assertInScope, centerFilter, requireWriteCenter, type CenterScope } from "./scope";
import { NAME_MAX, nameFields } from "./setup/named-items";
import { parseInput } from "./validate";

/** A set as offered when giving one to an account. `centerId` null means all branches. */
export type AssignableSet = {
  id: string;
  name: string;
  nameEn: string | null;
  centerId: string | null;
  permissions: Permission[];
};

const SET_COLUMNS = {
  id: permissionSets.id,
  name: permissionSets.name,
  nameEn: permissionSets.nameEn,
  centerId: permissionSets.centerId,
  permissions: permissionSets.permissions,
} as const;

type SetRow = { id: string; name: string; nameEn: string | null; centerId: string | null; permissions: string[] };

/** Known cells only, in `PERMISSIONS` order (unknown stored keys grant nothing, as in `staffGrants`). */
function knownCells(stored: readonly string[]): Permission[] {
  const held = new Set(stored);
  return PERMISSIONS.filter((p) => held.has(p));
}

function toAssignable(row: SetRow): AssignableSet {
  return { ...row, permissions: knownCells(row.permissions) };
}

/** Sets a staff member of `centerId` may hold: that branch's own, plus every all-branches set. */
function validFor(centerId: string): SQL {
  return or(eq(permissionSets.centerId, centerId), isNull(permissionSets.centerId)) as SQL;
}

/** Giving a set needs `staff.add` (on create) or `staff.edit` (on change); a branch actor only in their branch. */
function requireGiver(actor: Actor, centerId: string): void {
  if (!canAny(actor, ["staff.add", "staff.edit"])) throw new ForbiddenError();
  if (!isAllCentersRole(actor.role) && actor.centerId !== centerId) throw new ForbiddenError();
}

/** Sets valid for `centerId` (its own + all-branches) that the actor may give; needs staff.add or staff.edit. Ordered by name. */
export async function listAssignableSets(db: Db, actor: Actor, centerId: string): Promise<AssignableSet[]> {
  requireGiver(actor, centerId);
  if (!isUuid(centerId)) return [];
  const rows = await db
    .select(SET_COLUMNS)
    .from(permissionSets)
    .where(validFor(centerId))
    .orderBy(asc(permissionSets.name), asc(permissionSets.id));
  return rows.map(toAssignable).filter((s) => grantsWithin(actor, s.permissions));
}

const notInBranch = () =>
  new ValidationError("notInBranch", { permissionSetId: { code: "notInBranch" } });

/**
 * Inside a tx: the set `FOR SHARE`, valid for centerId and givable, or throws (notInBranch on
 * field permissionSetId / ForbiddenError("cannotGrant")). The share lock holds off an edit or
 * delete of the set until the caller's transaction ends.
 */
export async function lockGivableSet(
  tx: Executor,
  actor: Actor,
  centerId: string,
  setId: unknown,
): Promise<AssignableSet> {
  requireGiver(actor, centerId);
  if (!isUuid(setId)) throw notInBranch();
  const [row] = await tx
    .select(SET_COLUMNS)
    .from(permissionSets)
    .where(and(eq(permissionSets.id, setId), validFor(centerId)))
    .for("share");
  if (!row) throw notInBranch();
  const set = toAssignable(row);
  if (!grantsWithin(actor, set.permissions)) throw new ForbiddenError("cannotGrant");
  return set;
}

/* ------------------------------------------------------------------ */
/* The «صلاحيات» page: list, create, edit and delete sets (spec §6).   */
/* ------------------------------------------------------------------ */

/** A set as listed on the «صلاحيات» page. `holders` counts accounts in the scope's branches only (R7). */
export type PermissionSetRow = {
  id: string;
  centerId: string | null;
  centerName: string | null;
  centerNameEn: string | null;
  name: string;
  nameEn: string | null;
  permissions: Permission[];
  holders: number;
  editable: boolean;
};

const setSchema = z.object({
  ...nameFields,
  scope: z.enum(["all", "branch"], "invalid"),
  permissions: z.array(z.enum(PERMISSIONS, "invalid"), "invalid").transform(normalizeGrants),
});

type SetInput = z.infer<typeof setSchema>;

/** R3: both partial unique indexes read as a taken name. */
const SET_ERRORS = {
  permission_sets_center_name_unique: { code: "setNameTaken", field: "name" },
  permission_sets_global_name_unique: { code: "setNameTaken", field: "name" },
} as const;

/** The developer, the owner and managers; never staff, whatever they hold. */
function requireSetManager(actor: Actor): void {
  if (!canManagePermissionSets(actor)) throw new ForbiddenError();
}

/** Sets the scope shows: every all-branches set plus the scope's own branch sets. */
function visibleIn(scope: CenterScope): SQL {
  return or(isNull(permissionSets.centerId), centerFilter(permissionSets.centerId, scope)) as SQL;
}

function parseSet(input: unknown): SetInput {
  return parseInput(setSchema, input, { maxLengths: NAME_MAX });
}

async function logSet(
  ex: Executor,
  actor: Actor,
  verb: "create" | "update" | "delete",
  set: { id: string; centerId: string | null; name: string; permissions: readonly string[] },
  logCenterId: string | null = set.centerId,
): Promise<void> {
  await recordActivity(ex, {
    actor,
    centerId: logCenterId,
    action: `permission_set.${verb}` as ActivityAction,
    entity: "permission_set",
    entityId: set.id,
    details: {
      name: set.name,
      scope: set.centerId === null ? "all" : "branch",
      count: set.permissions.length,
    },
  });
}

/** Accounts holding `setId` that also match `where` (`centers` is left-joined on the account's branch). */
async function countHolders(ex: Executor, setId: string, where: SQL): Promise<number> {
  const [row] = await ex
    .select({ n: count() })
    .from(user)
    .leftJoin(centers, eq(user.centerId, centers.id))
    .where(and(eq(user.permissionSetId, setId), where));
  return row?.n ?? 0;
}

/**
 * Inside a tx: the set the actor may edit, locked `FOR UPDATE` (which also holds off a
 * concurrent `lockGivableSet`). Out of scope or unknown is `NotFoundError`; visible but
 * not editable (a manager and an all-branches set) is `ForbiddenError`.
 */
async function lockEditableSet(tx: Executor, actor: Actor, scope: CenterScope, id: string): Promise<SetRow> {
  const [row] = await tx
    .select(SET_COLUMNS)
    .from(permissionSets)
    .where(and(eq(permissionSets.id, id), visibleIn(scope)))
    .for("update");
  if (!row) throw new NotFoundError();
  if (row.centerId !== null) assertInScope(scope, row.centerId);
  if (!canEditPermissionSet(actor, row)) throw new ForbiddenError();
  return row;
}

/** All-branches sets first, then by branch name, then by name; holders counted in the scope's branches. */
export async function listPermissionSets(db: Db, actor: Actor, scope: CenterScope): Promise<PermissionSetRow[]> {
  requireSetManager(actor);
  const rows = await db
    .select({ ...SET_COLUMNS, centerName: centers.name, centerNameEn: centers.nameEn })
    .from(permissionSets)
    .leftJoin(centers, eq(permissionSets.centerId, centers.id))
    .where(visibleIn(scope))
    .orderBy(
      sql`${permissionSets.centerId} IS NOT NULL`,
      asc(centers.name),
      asc(permissionSets.name),
      asc(permissionSets.id),
    );
  // Scopes never hold a deleted branch, so its accounts are never counted (R7).
  const counts = await db
    .select({ setId: user.permissionSetId, n: count() })
    .from(user)
    .where(and(isNotNull(user.permissionSetId), centerFilter(user.centerId, scope)))
    .groupBy(user.permissionSetId);
  const holders = new Map(counts.map((c) => [c.setId, c.n]));
  return rows.map((row) => ({
    id: row.id,
    centerId: row.centerId,
    centerName: row.centerName,
    centerNameEn: row.centerNameEn,
    name: row.name,
    nameEn: row.nameEn,
    permissions: knownCells(row.permissions),
    holders: holders.get(row.id) ?? 0,
    editable: canEditPermissionSet(actor, row),
  }));
}

/** `scope: "all"` needs the owner or the developer; `"branch"` goes to the scope's branch (`requireWriteCenter`). */
export async function createPermissionSet(
  db: Db,
  actor: Actor,
  scope: CenterScope,
  input: unknown,
): Promise<{ id: string }> {
  requireSetManager(actor);
  const data = parseSet(input);
  let centerId: string | null = null;
  if (data.scope === "all") {
    if (!isAllCentersRole(actor.role)) throw new ForbiddenError();
  } else {
    centerId = requireWriteCenter(scope);
  }
  if (!canEditPermissionSet(actor, { centerId })) throw new ForbiddenError();
  try {
    return await db.transaction(async (tx) => {
      const [row] = await tx
        .insert(permissionSets)
        .values({ centerId, name: data.name, nameEn: data.nameEn, permissions: data.permissions })
        .returning({ id: permissionSets.id });
      await logSet(tx, actor, "create", { id: row.id, centerId, name: data.name, permissions: data.permissions });
      return row;
    });
  } catch (err) {
    return translateDbError(err, SET_ERRORS);
  }
}

/**
 * Renames, re-ticks or re-scopes a set; holders see the change on their next request.
 * A one-branch set keeps its branch or widens to all branches (owner or developer only).
 * An all-branches set narrows to the scope's branch only if nobody in another live branch holds it;
 * holders in a deleted branch lose the link (R7).
 */
export async function updatePermissionSet(
  db: Db,
  actor: Actor,
  scope: CenterScope,
  id: string,
  input: unknown,
): Promise<void> {
  requireSetManager(actor);
  if (!isUuid(id)) throw new NotFoundError();
  const data = parseSet(input);
  try {
    await db.transaction(async (tx) => {
      const row = await lockEditableSet(tx, actor, scope, id);
      let centerId: string | null;
      if (data.scope === "all") {
        if (row.centerId !== null && !isAllCentersRole(actor.role)) throw new ForbiddenError();
        centerId = null;
      } else if (row.centerId !== null) {
        // Sets never move between branches.
        centerId = row.centerId;
      } else {
        const target = requireWriteCenter(scope);
        const outside = or(isNull(user.centerId), ne(user.centerId, target)) as SQL;
        // Holders in live branches other than the target block it (R7); none may keep another branch's set.
        const elsewhere = await countHolders(tx, row.id, and(outside, isNull(centers.deletedAt)) as SQL);
        if (elsewhere > 0) {
          throw new ValidationError({ code: "setHeldElsewhere", params: { count: elsewhere } });
        }
        // Holders in a deleted branch's undo window lose the link, as a delete would leave them (R2, R7).
        await tx
          .update(user)
          .set({ permissionSetId: null })
          .where(
            and(
              eq(user.permissionSetId, row.id),
              outside,
              inArray(user.centerId, tx.select({ id: centers.id }).from(centers).where(isNotNull(centers.deletedAt))),
            ),
          );
        centerId = target;
      }
      await tx
        .update(permissionSets)
        .set({ centerId, name: data.name, nameEn: data.nameEn, permissions: data.permissions })
        .where(eq(permissionSets.id, row.id));
      // Logged under the branch involved, before or after, so a widened set stays in its branch's log.
      await logSet(
        tx,
        actor,
        "update",
        { id: row.id, centerId, name: data.name, permissions: data.permissions },
        centerId ?? row.centerId,
      );
    });
  } catch (err) {
    return translateDbError(err, SET_ERRORS);
  }
}

/**
 * Deletes a set nobody in a live branch holds (`setInUse` with the count otherwise). Holders
 * in a deleted branch's undo window lose the link (ON DELETE SET NULL, R2 and R7).
 */
export async function deletePermissionSet(db: Db, actor: Actor, scope: CenterScope, id: string): Promise<void> {
  requireSetManager(actor);
  if (!isUuid(id)) throw new NotFoundError();
  await db.transaction(async (tx) => {
    const row = await lockEditableSet(tx, actor, scope, id);
    const inUse = await countHolders(tx, row.id, isNull(centers.deletedAt));
    if (inUse > 0) throw new ValidationError({ code: "setInUse", params: { count: inUse } });
    await tx.delete(permissionSets).where(eq(permissionSets.id, row.id));
    await logSet(tx, actor, "delete", { ...row, permissions: knownCells(row.permissions) });
  });
}
