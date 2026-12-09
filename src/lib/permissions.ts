import type { Role } from "@/lib/roles";
import { ForbiddenError } from "@/lib/errors";

export const PERMISSIONS = [
  "students.view",
  "students.create",
  "students.edit",
  "students.delete",
  "groups.view",
  "groups.manage",
  "attendance.take",
  "attendance.edit",
  "payments.collect",
  "payments.void",
  "charges.manage",
  "exams.manage",
  "grades.enter",
  "reports.financial",
  "reports.attendance",
  "settings.manage",
  "accounts.manage",
  "logs.view",
] as const;

export type Permission = (typeof PERMISSIONS)[number];

export interface PermissionHolder {
  role: Role;
  permissions: ReadonlySet<Permission>;
}

/** Roles that hold every permission without per-user grants. */
export function hasAllPermissions(role: Role): boolean {
  return role === "developer" || role === "owner" || role === "manager";
}

export function can(who: PermissionHolder, p: Permission): boolean {
  if (hasAllPermissions(who.role)) return true;
  if (who.role === "staff") return who.permissions.has(p);
  return false;
}

export function requirePermission(who: PermissionHolder, p: Permission): void {
  if (!can(who, p)) throw new ForbiddenError();
}

export function grantableBy(who: PermissionHolder, requested: Permission[]): Permission[] {
  if (hasAllPermissions(who.role)) return [...requested];
  if (who.role === "staff" && who.permissions.has("accounts.manage")) {
    return requested.filter((p) => who.permissions.has(p));
  }
  return [];
}
