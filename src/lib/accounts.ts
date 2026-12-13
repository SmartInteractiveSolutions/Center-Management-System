import { can, type Permission, type PermissionHolder } from "@/lib/permissions";
import type { Role } from "@/lib/roles";

/** The account being looked at or changed, as stored (never the request's claim). */
export type AccountTarget = {
  id: string;
  role: Role;
  centerId: string | null;
  permissions: ReadonlySet<Permission>;
};

export type AccountActor = PermissionHolder & { userId: string; centerId: string | null };

/**
 * Roles the actor may create. "owner" (any number of them, never in a branch) only for
 * the developer and owners; the service refuses it from anyone else.
 */
export function creatableRoles(actor: AccountActor): Role[] {
  switch (actor.role) {
    case "developer":
    case "owner":
      return ["owner", "manager", "staff"];
    case "manager":
      return ["staff"];
    case "staff":
      return can(actor, "staff.add") ? ["staff"] : [];
    default:
      return [];
  }
}

/** Whether the actor may see the account (list, open). The developer is invisible to all but themselves. */
export function canSeeAccount(actor: AccountActor, target: AccountTarget): boolean {
  if (actor.role === "developer") return true;
  if (target.role === "developer") return false;
  if (actor.role === "owner") return true;
  if (!can(actor, "staff.view")) return false;
  return actor.centerId !== null && target.centerId === actor.centerId;
}

/**
 * Decision 2. Nobody manages themselves here; `target` must be the stored account. The
 * developer manages every owner; an owner manages no other owner, so two owners can't
 * lock each other out. Staff
 * need `staff.edit` for a staff target (holding everything it holds), and `students.edit`
 * or `parents.edit` for a student or parent (R10).
 */
export function canManage(actor: AccountActor, target: AccountTarget): boolean {
  if (actor.userId === target.id) return false;
  if (actor.role === "developer") return true;
  if (target.role === "developer") return false;
  if (actor.role === "owner") return target.role !== "owner";
  if (actor.centerId === null || target.centerId !== actor.centerId) return false;

  if (actor.role === "manager") {
    return target.role === "staff" || target.role === "student" || target.role === "parent";
  }
  if (actor.role === "staff") {
    if (target.role === "student") return can(actor, "students.edit");
    if (target.role === "parent") return can(actor, "parents.edit");
    if (target.role === "staff") {
      if (!can(actor, "staff.edit")) return false;
      for (const p of target.permissions) if (!actor.permissions.has(p)) return false;
      return true;
    }
  }
  return false;
}
