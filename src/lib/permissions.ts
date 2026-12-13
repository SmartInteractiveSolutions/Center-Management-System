import type { Role } from "@/lib/roles";
import { ForbiddenError } from "@/lib/errors";

/** The kinds of access, in column order. */
export const PERMISSION_VERBS = ["view", "add", "edit", "delete"] as const;
export type PermissionVerb = (typeof PERMISSION_VERBS)[number];

/**
 * The access table (spec §5): one row per area, with the cells that exist for it.
 * `built` is false while the area's pages don't exist yet; its cells are still grantable.
 */
export const ACCESS_TABLE = [
  { area: "students", verbs: ["view", "add", "edit", "delete"], built: true },
  { area: "parents", verbs: ["view", "add", "edit", "delete"], built: true },
  { area: "teachers", verbs: ["view", "add", "edit", "delete"], built: true },
  { area: "groups", verbs: ["view", "add", "edit", "delete"], built: true },
  { area: "rooms", verbs: ["view", "add", "edit", "delete"], built: true },
  { area: "levels", verbs: ["view", "add", "edit", "delete"], built: true },
  { area: "attendance", verbs: ["view", "add", "edit"], built: false },
  { area: "payments", verbs: ["view", "add", "edit", "delete"], built: false },
  { area: "exams", verbs: ["view", "add", "edit", "delete"], built: false },
  { area: "financialReports", verbs: ["view"], built: false },
  { area: "attendanceReports", verbs: ["view"], built: false },
  { area: "staff", verbs: ["view", "add", "edit", "delete"], built: true },
  { area: "campaigns", verbs: ["view", "add", "edit", "delete"], built: false },
  { area: "activityLog", verbs: ["view"], built: false },
] as const satisfies readonly { area: string; verbs: readonly PermissionVerb[]; built: boolean }[];

type AccessRow = (typeof ACCESS_TABLE)[number];
export type PermissionArea = AccessRow["area"];

/** `<area>.<verb>` for exactly the cells of the table (distributes over the rows). */
export type Permission = AccessRow extends infer R
  ? R extends { area: infer A extends string; verbs: readonly (infer V extends PermissionVerb)[] }
    ? `${A}.${V}`
    : never
  : never;

/** Every cell, in table order, verbs in `PERMISSION_VERBS` order. */
export const PERMISSIONS: readonly Permission[] = ACCESS_TABLE.flatMap((row) =>
  PERMISSION_VERBS.filter((v) => (row.verbs as readonly PermissionVerb[]).includes(v)).map(
    (v) => `${row.area}.${v}` as Permission,
  ),
);

const KNOWN: ReadonlySet<string> = new Set(PERMISSIONS);
const ORDER: ReadonlyMap<Permission, number> = new Map(PERMISSIONS.map((p, i) => [p, i]));

export function isPermission(value: string): value is Permission {
  return KNOWN.has(value);
}

export type AreaRights = Record<PermissionVerb, boolean>;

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

/** True when `who` holds at least one of `ps`. */
export function canAny(who: PermissionHolder, ps: readonly Permission[]): boolean {
  return ps.some((p) => can(who, p));
}

export function requirePermission(who: PermissionHolder, p: Permission): void {
  if (!can(who, p)) throw new ForbiddenError();
}

/** What `who` may do in `area`; a verb the area has no cell for is false. */
export function areaRights(who: PermissionHolder, area: PermissionArea): AreaRights {
  const rights = { view: false, add: false, edit: false, delete: false };
  for (const verb of PERMISSION_VERBS) {
    const key = `${area}.${verb}`;
    rights[verb] = isPermission(key) && can(who, key);
  }
  return rights;
}

const areaOf = (p: Permission) => p.slice(0, p.indexOf(".")) as PermissionArea;
const viewOf = (area: PermissionArea) => `${area}.view` as Permission;

/** Known keys only, once each, with `<area>.view` added for any write, in `PERMISSIONS` order. */
export function normalizeGrants(keys: readonly string[]): Permission[] {
  const out = new Set<Permission>();
  for (const key of keys) {
    if (!isPermission(key)) continue;
    out.add(key);
    out.add(viewOf(areaOf(key)));
  }
  return [...out].sort((a, b) => ORDER.get(a)! - ORDER.get(b)!);
}

/** Ticks or unticks one cell: a write ticks its view; unticking view clears the row. */
export function toggleCell(grants: readonly Permission[], key: Permission, on: boolean): Permission[] {
  if (on) return normalizeGrants([...grants, key]);
  const area = areaOf(key);
  const clearsRow = key === viewOf(area);
  return normalizeGrants(grants.filter((p) => p !== key && !(clearsRow && areaOf(p) === area)));
}

/** Whether every grant is one `who` holds: always for the all-permission roles, never for students and parents. */
export function grantsWithin(who: PermissionHolder, grants: Iterable<Permission>): boolean {
  if (hasAllPermissions(who.role)) return true;
  if (who.role !== "staff") return false;
  for (const p of grants) if (!who.permissions.has(p)) return false;
  return true;
}

/**
 * A staff member's permissions from their set (R13): none without a set or when the set
 * belongs to another branch; unknown keys are dropped.
 */
export function staffGrants(
  userCenterId: string | null,
  set: { centerId: string | null; permissions: readonly string[] } | null,
): ReadonlySet<Permission> {
  if (!set) return new Set();
  if (set.centerId !== null && set.centerId !== userCenterId) return new Set();
  return new Set(set.permissions.filter(isPermission));
}

/** The «صلاحيات» page: the developer, the owner and managers; never staff, whatever they hold. */
export function canManagePermissionSets(who: { role: Role }): boolean {
  return hasAllPermissions(who.role);
}

/** Card batches and print files (spec §9): the developer, the owner and managers; never staff. */
export function canManageCards(who: { role: Role }): boolean {
  return hasAllPermissions(who.role);
}

/** The new-term clean-up and its Excel export (spec §9, §10): the developer, the owner and managers; never staff. */
export function canRunTermCleanup(who: { role: Role }): boolean {
  return hasAllPermissions(who.role);
}

/** A branch's WhatsApp connection (campaigns spec): the developer, the owner and managers; never staff. */
export function canManageWhatsApp(who: { role: Role }): boolean {
  return hasAllPermissions(who.role);
}

/** The owner and the developer edit every set; a manager only their own branch's. */
export function canEditPermissionSet(
  who: { role: Role; centerId: string | null },
  set: { centerId: string | null },
): boolean {
  if (who.role === "developer" || who.role === "owner") return true;
  if (who.role === "manager") return who.centerId !== null && set.centerId === who.centerId;
  return false;
}
