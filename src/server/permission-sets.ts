import { and, asc, eq, isNull, or, type SQL } from "drizzle-orm";
import { permissionSets } from "@/db/schema";
import type { Db, Executor } from "@/db/types";
import { ForbiddenError, ValidationError } from "@/lib/errors";
import { PERMISSIONS, canAny, grantsWithin, type Permission } from "@/lib/permissions";
import { isAllCentersRole } from "@/lib/roles";
import { isUuid } from "@/lib/uuid";
import type { Actor } from "./actor";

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
