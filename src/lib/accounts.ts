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

/** Roles the actor may create; `ownerExists` removes "owner" for the developer. */
export function creatableRoles(actor: AccountActor, ownerExists: boolean): Role[] {
  switch (actor.role) {
    case "developer":
      return ownerExists ? ["manager", "staff"] : ["owner", "manager", "staff"];
    case "owner":
      return ["manager", "staff"];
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
 * Decision 2. Nobody manages themselves here; `target` must be the stored account. Staff
 * need `staff.edit` for a staff target (holding everything it holds), and `students.edit`
 * or `parents.edit` for a student or parent (R10).
 */
export function canManage(actor: AccountActor, target: AccountTarget): boolean {
  if (actor.userId === target.id) return false;
  if (actor.role === "developer") return true;
  if (target.role === "developer") return false;
  if (actor.role === "owner") return true;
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
