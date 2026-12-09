import { and, asc, eq, ilike, inArray, isNull, or, type SQL } from "drizzle-orm";
import { z } from "zod";
import { centers, user, userPermissions } from "@/db/schema";
import type { Db } from "@/db/types";
import {
  canManage,
  canSeeAccount,
  creatableRoles,
  type AccountTarget,
} from "@/lib/accounts";
import { ForbiddenError, NotFoundError, ValidationError } from "@/lib/errors";
import { normalizeEgyptianMobile } from "@/lib/phone";
import {
  PERMISSIONS,
  grantableBy,
  requirePermission,
  type Permission,
} from "@/lib/permissions";
import { ROLES, isValidUsername, normalizeUsername, type Role } from "@/lib/roles";
import { recordActivity } from "./activity";
import type { Actor } from "./actor";
import type { Auth } from "./auth-config";
import { createAuthUser } from "./auth-users";
import { translateDbError } from "./db-errors";
import { centerFilter, requireWriteCenter, type CenterScope } from "./scope";
import { parseInput } from "./validate";

/** The roles this screen lists and manages (Decision 1). */
const LISTED_ROLES = ["owner", "manager", "staff"] as const;
type ListedRole = (typeof LISTED_ROLES)[number];

export const DEACTIVATED_REASON = "deactivated";
const NAME_MAX = 80;
const MAX_LENGTHS = { name: NAME_MAX } as const;

export type AccountRow = {
  id: string;
  name: string;
  username: string;
  role: Role;
  centerId: string | null;
  centerName: string | null;
  centerNameEn: string | null;
  phone: string | null;
  active: boolean;
  manageable: boolean;
};

export type AccountDetail = AccountRow & { permissions: Permission[] };

export type AccountFilter = {
  role?: ListedRole;
  status?: "active" | "inactive";
  q?: string;
};

const PERMISSION_SET: ReadonlySet<string> = new Set(PERMISSIONS);

function isPermission(value: string): value is Permission {
  return PERMISSION_SET.has(value);
}

function isRole(value: string): value is Role {
  return (ROLES as readonly string[]).includes(value);
}

const name = z.string("required").trim().min(1, "required").max(NAME_MAX, "tooLong");

const phone = z
  .string("invalidPhone")
  .trim()
  .optional()
  .nullable()
  .transform((v, ctx) => {
    if (!v) return null;
    const normalized = normalizeEgyptianMobile(v);
    if (!normalized) {
      ctx.addIssue({ code: "custom", message: "invalidPhone" });
      return z.NEVER;
    }
    return normalized;
  });

const usernameField = z
  .string("usernameFormat")
  .transform(normalizeUsername)
  .refine(isValidUsername, "usernameFormat");

const password = z
  .string("passwordLength")
  .min(8, "passwordLength")
  .max(128, "passwordLength");

const permissionList = z
  .array(z.enum(PERMISSIONS, "invalid"), "invalid")
  .transform((list) => [...new Set(list)]);

const roleField = z.enum(LISTED_ROLES, "invalid");

const createSchema = z.object({
  name,
  username: usernameField,
  password,
  role: roleField,
  phone,
  permissions: permissionList.default([]),
});

const updateSchema = z.object({
  name,
  phone: phone.optional(),
  role: roleField.optional(),
});

const resetSchema = z.object({ password });

/** Staff accounts: `staff.view` to list and open, `staff.add` to create, `staff.edit` to change. */
function requireManage(actor: Actor, p: "staff.view" | "staff.add" | "staff.edit"): void {
  requirePermission(actor, p);
}

/** Rows the scope allows; center-less rows (the owner) count only in "all" scope. */
function scopeCondition(scope: CenterScope): SQL {
  const inScope = centerFilter(user.centerId, scope);
  return scope.kind === "all" ? (or(isNull(user.centerId), inScope) as SQL) : inScope;
}

async function permissionsOf(
  db: Db,
  rows: { id: string; role: string }[],
): Promise<Map<string, Permission[]>> {
  const staffIds = rows.filter((r) => r.role === "staff").map((r) => r.id);
  const map = new Map<string, Permission[]>();
  if (staffIds.length === 0) return map;
  const granted = await db
    .select({ userId: userPermissions.userId, permission: userPermissions.permission })
    .from(userPermissions)
    .where(inArray(userPermissions.userId, staffIds));
  for (const g of granted) {
    if (!isPermission(g.permission)) continue;
    const list = map.get(g.userId) ?? [];
    list.push(g.permission);
    map.set(g.userId, list);
  }
  return map;
}

type UserRow = {
  id: string;
  name: string;
  username: string;
  role: string;
  centerId: string | null;
  centerName: string | null;
  centerNameEn: string | null;
  phone: string | null;
  banned: boolean | null;
};

const ROW_COLUMNS = {
  id: user.id,
  name: user.name,
  username: user.username,
  role: user.role,
  centerId: user.centerId,
  centerName: centers.name,
  centerNameEn: centers.nameEn,
  phone: user.phone,
  banned: user.banned,
} as const;

function toTarget(row: UserRow, perms: Permission[] | undefined): AccountTarget | null {
  if (!isRole(row.role)) return null;
  return {
    id: row.id,
    role: row.role,
    centerId: row.centerId,
    permissions: new Set(perms ?? []),
  };
}

function toRow(actor: Actor, row: UserRow, target: AccountTarget): AccountRow {
  return {
    id: row.id,
    name: row.name,
    username: row.username,
    role: target.role,
    centerId: row.centerId,
    centerName: row.centerName,
    centerNameEn: row.centerNameEn,
    phone: row.phone,
    active: !row.banned,
    manageable: canManage(actor, target),
  };
}

function escapeLike(q: string): string {
  return q.replace(/[\\%_]/g, "\\$&");
}

export async function listAccounts(
  db: Db,
  actor: Actor,
  scope: CenterScope,
  f: AccountFilter,
): Promise<AccountRow[]> {
  requireManage(actor, "staff.view");
  const conditions: SQL[] = [
    inArray(user.role, [...LISTED_ROLES]),
    scopeCondition(scope),
  ];
  if (f.role && (LISTED_ROLES as readonly string[]).includes(f.role)) {
    conditions.push(eq(user.role, f.role));
  }
  if (f.status === "active") conditions.push(or(isNull(user.banned), eq(user.banned, false)) as SQL);
  if (f.status === "inactive") conditions.push(eq(user.banned, true));
  const q = f.q?.trim();
  if (q) {
    const pattern = `%${escapeLike(q)}%`;
    conditions.push(or(ilike(user.name, pattern), ilike(user.username, pattern)) as SQL);
  }
  const rows = await db
    .select(ROW_COLUMNS)
    .from(user)
    .leftJoin(centers, eq(user.centerId, centers.id))
    .where(and(...conditions))
    .orderBy(asc(user.name), asc(user.username));
  const perms = await permissionsOf(db, rows);
  const out: AccountRow[] = [];
  for (const row of rows) {
    const target = toTarget(row, perms.get(row.id));
    if (!target || !canSeeAccount(actor, target)) continue;
    out.push(toRow(actor, row, target));
  }
  return out;
}

/**
 * Loads the stored account the actor may see, or NotFoundError. The developer is
 * loadable (so the developer themselves get a Forbidden, not a not-found) but only
 * `canSeeAccount` lets anyone else past.
 */
async function loadVisible(
  db: Db,
  actor: Actor,
  scope: CenterScope,
  id: unknown,
): Promise<{ row: UserRow; target: AccountTarget; permissions: Permission[] }> {
  if (typeof id !== "string" || id.length === 0 || id.length > 128) throw new NotFoundError();
  const [row] = await db
    .select(ROW_COLUMNS)
    .from(user)
    .leftJoin(centers, eq(user.centerId, centers.id))
    .where(
      and(
        eq(user.id, id),
        inArray(user.role, ["developer", ...LISTED_ROLES]),
        scopeCondition(scope),
      ),
    )
    .limit(1);
  if (!row) throw new NotFoundError();
  const perms = (await permissionsOf(db, [row])).get(row.id) ?? [];
  const target = toTarget(row, perms);
  if (!target || !canSeeAccount(actor, target)) throw new NotFoundError();
  return { row, target, permissions: perms };
}

/** Visible and manageable by the actor, judged on the stored account, never on input. */
async function loadManageable(db: Db, actor: Actor, scope: CenterScope, id: unknown) {
  requireManage(actor, "staff.edit");
  const loaded = await loadVisible(db, actor, scope, id);
  if (!canManage(actor, loaded.target)) throw new ForbiddenError();
  return loaded;
}

export async function getAccount(
  db: Db,
  actor: Actor,
  scope: CenterScope,
  id: string,
): Promise<AccountDetail> {
  requireManage(actor, "staff.view");
  const { row, target, permissions } = await loadVisible(db, actor, scope, id);
  return { ...toRow(actor, row, target), permissions };
}

export async function ownerExists(db: Db): Promise<boolean> {
  const [row] = await db.select({ id: user.id }).from(user).where(eq(user.role, "owner")).limit(1);
  return !!row;
}

const CREATE_ERRORS = {
  user_single_owner: { code: "ownerExists", field: "role" },
  user_username_unique: { code: "usernameTaken", field: "username" },
  user_email_unique: { code: "usernameTaken", field: "username" },
} as const;

export async function createAccount(
  db: Db,
  auth: Auth,
  actor: Actor,
  scope: CenterScope,
  input: unknown,
): Promise<{ id: string }> {
  requireManage(actor, "staff.add");
  const data = parseInput(createSchema, input, { maxLengths: MAX_LENGTHS });

  const hasOwner = await ownerExists(db);
  if (data.role === "owner" && hasOwner && actor.role === "developer") {
    throw new ValidationError("ownerExists", { role: { code: "ownerExists" } });
  }
  if (!creatableRoles(actor, hasOwner).includes(data.role)) throw new ForbiddenError();

  const centerId = data.role === "owner" ? null : requireWriteCenter(scope);

  if (data.role !== "staff" && data.permissions.length > 0) {
    throw new ValidationError("permissionsStaffOnly");
  }
  const permissions: Permission[] = data.permissions;
  if (grantableBy(actor, permissions).length !== permissions.length) {
    throw new ForbiddenError("cannotGrant");
  }

  const [taken] = await db
    .select({ id: user.id })
    .from(user)
    .where(eq(user.username, data.username))
    .limit(1);
  if (taken) throw new ValidationError("usernameTaken", { username: { code: "usernameTaken" } });

  let id: string;
  try {
    ({ id } = await createAuthUser(auth, {
      username: data.username,
      password: data.password,
      name: data.name,
      role: data.role,
      centerId,
      phone: data.phone ?? undefined,
    }));
  } catch (err) {
    translateDbError(err, CREATE_ERRORS);
  }

  try {
    if (permissions.length > 0) {
      await db
        .insert(userPermissions)
        .values(permissions.map((permission) => ({ userId: id, permission })));
    }
  } catch (err) {
    await db.delete(user).where(eq(user.id, id));
    throw err;
  }

  await recordActivity(db, {
    actor,
    centerId,
    action: "account.create",
    entity: "account",
    entityId: id,
    details: { role: data.role, username: data.username },
  });
  return { id };
}

export async function updateAccount(
  db: Db,
  actor: Actor,
  scope: CenterScope,
  id: string,
  input: unknown,
): Promise<void> {
  const loaded = await loadManageable(db, actor, scope, id);
  const data = parseInput(updateSchema, input, { maxLengths: MAX_LENGTHS });
  const { target } = loaded;

  let newRole: Role | null = null;
  if (data.role !== undefined && data.role !== target.role) {
    const allowed =
      (target.role === "manager" || target.role === "staff") &&
      (data.role === "manager" || data.role === "staff") &&
      creatableRoles(actor, true).includes(data.role);
    if (!allowed) throw new ForbiddenError();
    newRole = data.role;
  }

  await db.transaction(async (tx) => {
    await tx
      .update(user)
      .set({
        name: data.name,
        ...(data.phone !== undefined ? { phone: data.phone } : {}),
        ...(newRole ? { role: newRole } : {}),
      })
      .where(eq(user.id, target.id));
    if (newRole === "manager") {
      await tx.delete(userPermissions).where(eq(userPermissions.userId, target.id));
    }
    await recordActivity(tx, {
      actor,
      centerId: target.centerId,
      action: "account.update",
      entity: "account",
      entityId: target.id,
      details: { username: loaded.row.username, ...(newRole ? { role: newRole } : {}) },
    });
  });
}

export async function setAccountPermissions(
  db: Db,
  actor: Actor,
  scope: CenterScope,
  id: string,
  perms: unknown,
): Promise<void> {
  const { target, row, permissions: existing } = await loadManageable(db, actor, scope, id);
  if (target.role !== "staff") throw new ValidationError("permissionsStaffOnly");
  const next = parseInput(z.object({ perms: permissionList }), { perms }).perms;

  const added = next.filter((p) => !existing.includes(p));
  if (grantableBy(actor, added).length !== added.length) throw new ForbiddenError("cannotGrant");

  await db.transaction(async (tx) => {
    await tx.delete(userPermissions).where(eq(userPermissions.userId, target.id));
    if (next.length > 0) {
      await tx
        .insert(userPermissions)
        .values(next.map((permission) => ({ userId: target.id, permission })));
    }
    await recordActivity(tx, {
      actor,
      centerId: target.centerId,
      action: "account.permissions",
      entity: "account",
      entityId: target.id,
      details: { username: row.username, count: next.length },
    });
  });
}

export async function resetAccountPassword(
  db: Db,
  auth: Auth,
  actor: Actor,
  scope: CenterScope,
  id: string,
  input: unknown,
): Promise<void> {
  const { target, row } = await loadManageable(db, actor, scope, id);
  const data = parseInput(resetSchema, input);
  const ctx = await auth.$context;
  const hash = await ctx.password.hash(data.password);
  await ctx.internalAdapter.updatePassword(target.id, hash);
  await ctx.internalAdapter.deleteUserSessions(target.id);
  await recordActivity(db, {
    actor,
    centerId: target.centerId,
    action: "account.password_reset",
    entity: "account",
    entityId: target.id,
    details: { username: row.username },
  });
}

export async function setAccountActive(
  db: Db,
  auth: Auth,
  actor: Actor,
  scope: CenterScope,
  id: string,
  active: boolean,
): Promise<void> {
  const { target, row } = await loadManageable(db, actor, scope, id);
  await db.transaction(async (tx) => {
    if (active) {
      // Only a "deactivated" ban is ours to lift; a branch-deleted ban waits for the restore.
      await tx
        .update(user)
        .set({ banned: false, banReason: null, banExpires: null })
        .where(and(eq(user.id, target.id), eq(user.banReason, DEACTIVATED_REASON)));
    } else {
      // Never overwrite another ban's reason.
      await tx
        .update(user)
        .set({ banned: true, banReason: DEACTIVATED_REASON, banExpires: null })
        .where(and(eq(user.id, target.id), or(isNull(user.banned), eq(user.banned, false))));
    }
    await recordActivity(tx, {
      actor,
      centerId: target.centerId,
      action: active ? "account.activate" : "account.deactivate",
      entity: "account",
      entityId: target.id,
      details: { username: row.username },
    });
  });
  if (!active) {
    const ctx = await auth.$context;
    await ctx.internalAdapter.deleteUserSessions(target.id);
  }
}
