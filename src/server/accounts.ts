import { and, asc, eq, ilike, inArray, isNull, like, ne, notIlike, or, type SQL } from "drizzle-orm";
import { z } from "zod";
import { centers, permissionSets, user } from "@/db/schema";
import type { Db } from "@/db/types";
import {
  canManage,
  canSeeAccount,
  creatableRoles,
  type AccountTarget,
} from "@/lib/accounts";
import { ForbiddenError, NotFoundError, ValidationError } from "@/lib/errors";
import { normalizeEgyptianMobile } from "@/lib/phone";
import { PERMISSIONS, requirePermission, staffGrants, type Permission } from "@/lib/permissions";
import { ROLES, isReservedAccountUsername, isValidUsername, type Role } from "@/lib/roles";
import { usernameBaseFromEmail, usernameCandidate } from "@/lib/staff-username";
import { recordActivity } from "./activity";
import type { Actor } from "./actor";
import type { Auth } from "./auth-config";
import { SYNTHETIC_EMAIL_DOMAIN, createAuthUser, isSyntheticEmail, loginEmail } from "./auth-users";
import { translateDbError } from "./db-errors";
import { lockGivableSet } from "./permission-sets";
import { centerFilter, requireWriteCenter, type CenterScope } from "./scope";
import { parseInput } from "./validate";

/** The roles this screen lists and manages (Decision 1). */
const LISTED_ROLES = ["owner", "manager", "staff"] as const;
type ListedRole = (typeof LISTED_ROLES)[number];

export const DEACTIVATED_REASON = "deactivated";
const NAME_MAX = 80;
/** The longest valid email address (the login form accepts the same). */
export const EMAIL_MAX = 254;
const MAX_LENGTHS = { name: NAME_MAX, email: EMAIL_MAX } as const;

export type AccountRow = {
  id: string;
  name: string;
  /** The login name; hidden for accounts made with an email, shown when `email` is null. */
  username: string;
  /** The email the account signs in with; null for a username-made account (synthetic address). */
  email: string | null;
  role: Role;
  centerId: string | null;
  centerName: string | null;
  centerNameEn: string | null;
  phone: string | null;
  active: boolean;
  manageable: boolean;
  /** The staff account's set; null for every other role and for staff without one. */
  permissionSet: { id: string; name: string; nameEn: string | null } | null;
};

/** `permissions`: the set's effective cells (`staffGrants`), in `PERMISSIONS` order. */
export type AccountDetail = AccountRow & { permissions: Permission[] };

export type AccountFilter = {
  role?: ListedRole;
  status?: "active" | "inactive";
  q?: string;
};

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

/**
 * A login email: trimmed, lowercased, at most 254 characters, a valid address (Better
 * Auth's own check) and never the synthetic domain (refused at sign-in). With
 * `allowEmpty`, "" passes through for the caller to judge.
 */
function emailField(allowEmpty: boolean) {
  return z
    .string("required")
    .trim()
    .toLowerCase()
    .max(EMAIL_MAX, "tooLong")
    .superRefine((value, ctx) => {
      if (value === "") {
        if (!allowEmpty) ctx.addIssue({ code: "custom", message: "required" });
        return;
      }
      if (!z.email().safeParse(value).success || isSyntheticEmail(value)) {
        ctx.addIssue({ code: "custom", message: "emailFormat" });
      }
    });
}

const password = z
  .string("passwordLength")
  .min(8, "passwordLength")
  .max(128, "passwordLength");

const roleField = z.enum(LISTED_ROLES, "invalid");

const createSchema = z.object({
  name,
  email: emailField(false),
  password,
  role: roleField,
  phone,
  // Checked by `lockGivableSet`, which owns the notInBranch / cannotGrant codes.
  permissionSetId: z.unknown().optional(),
});

const updateSchema = z.object({
  name,
  phone: phone.optional(),
  role: roleField.optional(),
  // Absent: unchanged. "": unchanged for a username-made account, refused otherwise.
  email: emailField(true).optional(),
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

/** A missing set id: absent, null or an empty form value. */
function isAbsent(value: unknown): boolean {
  return value === undefined || value === null || value === "";
}

const setRequired = () => new ValidationError("required", { permissionSetId: { code: "required" } });

type UserRow = {
  id: string;
  name: string;
  username: string;
  email: string;
  role: string;
  centerId: string | null;
  centerName: string | null;
  centerNameEn: string | null;
  phone: string | null;
  banned: boolean | null;
  setId: string | null;
  setName: string | null;
  setNameEn: string | null;
  setCenterId: string | null;
  setPermissions: string[] | null;
};

const ROW_COLUMNS = {
  id: user.id,
  name: user.name,
  username: user.username,
  email: user.email,
  role: user.role,
  centerId: user.centerId,
  centerName: centers.name,
  centerNameEn: centers.nameEn,
  phone: user.phone,
  banned: user.banned,
  setId: permissionSets.id,
  setName: permissionSets.name,
  setNameEn: permissionSets.nameEn,
  setCenterId: permissionSets.centerId,
  setPermissions: permissionSets.permissions,
} as const;

/** The stored account with its **current** set's cells (§12.6); only staff hold any. */
function toTarget(row: UserRow): AccountTarget | null {
  if (!isRole(row.role)) return null;
  const set =
    row.setId === null ? null : { centerId: row.setCenterId, permissions: row.setPermissions ?? [] };
  return {
    id: row.id,
    role: row.role,
    centerId: row.centerId,
    permissions: row.role === "staff" ? staffGrants(row.centerId, set) : new Set(),
  };
}

/** The user rows with their branch and their set, both left-joined. */
function selectRows(db: Db) {
  return db
    .select(ROW_COLUMNS)
    .from(user)
    .leftJoin(centers, eq(user.centerId, centers.id))
    .leftJoin(permissionSets, eq(user.permissionSetId, permissionSets.id));
}

function toRow(actor: Actor, row: UserRow, target: AccountTarget): AccountRow {
  return {
    id: row.id,
    name: row.name,
    username: row.username,
    email: loginEmail(row.email),
    role: target.role,
    centerId: row.centerId,
    centerName: row.centerName,
    centerNameEn: row.centerNameEn,
    phone: row.phone,
    active: !row.banned,
    manageable: canManage(actor, target),
    permissionSet:
      row.setId === null || row.setName === null
        ? null
        : { id: row.setId, name: row.setName, nameEn: row.setNameEn },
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
    // The email only when it is a real one: every username-made account shares the synthetic domain.
    conditions.push(
      or(
        ilike(user.name, pattern),
        ilike(user.username, pattern),
        and(ilike(user.email, pattern), notIlike(user.email, `%@${SYNTHETIC_EMAIL_DOMAIN}`)),
      ) as SQL,
    );
  }
  const rows = await selectRows(db)
    .where(and(...conditions))
    .orderBy(asc(user.name), asc(user.username));
  const out: AccountRow[] = [];
  for (const row of rows) {
    const target = toTarget(row);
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
  const [row] = await selectRows(db)
    .where(
      and(
        eq(user.id, id),
        inArray(user.role, ["developer", ...LISTED_ROLES]),
        scopeCondition(scope),
      ),
    )
    .limit(1);
  if (!row) throw new NotFoundError();
  const target = toTarget(row);
  if (!target || !canSeeAccount(actor, target)) throw new NotFoundError();
  return { row, target, permissions: PERMISSIONS.filter((p) => target.permissions.has(p)) };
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
} as const;

const EMAIL_ERRORS = {
  user_email_unique: { code: "emailTaken", field: "email" },
} as const;

const emailTaken = () => new ValidationError("emailTaken", { email: { code: "emailTaken" } });

/** Whether another account (not `exceptId`) holds this normalized email. */
async function emailInUse(db: Db, email: string, exceptId?: string): Promise<boolean> {
  const [row] = await db
    .select({ id: user.id })
    .from(user)
    .where(exceptId ? and(eq(user.email, email), ne(user.id, exceptId)) : eq(user.email, email))
    .limit(1);
  return !!row;
}

async function usernameInUse(db: Db, username: string): Promise<boolean> {
  const [row] = await db.select({ id: user.id }).from(user).where(eq(user.username, username)).limit(1);
  return !!row;
}

/** How many inserts a race may cost before giving up; each lost race moves to the next name. */
const USERNAME_TRIES = 5;
/** Candidates looked at (taken ones are skipped without an insert). */
const USERNAME_CANDIDATES = 1000;

/**
 * Creates the login with the email and a hidden username made from it (`esraa`, then
 * `esraa2`, ...; see `usernameBaseFromEmail`). The names already taken are read once; an
 * insert that still fails because the email or the username was taken meanwhile gives
 * `emailTaken` or moves on to the next name, so two desks at once never collide.
 */
async function createWithGeneratedUsername(
  db: Db,
  auth: Auth,
  input: Omit<Parameters<typeof createAuthUser>[1], "username" | "email"> & { email: string },
): Promise<{ id: string; username: string }> {
  const base = usernameBaseFromEmail(input.email);
  // Every candidate up to the 3-digit suffixes starts with the base's first 26 characters.
  const prefix = escapeLike(base.slice(0, 26));
  const taken = new Set(
    (await db.select({ username: user.username }).from(user).where(like(user.username, `${prefix}%`))).map(
      (r) => r.username,
    ),
  );
  let tries = 0;
  for (let n = 1; n <= USERNAME_CANDIDATES && tries < USERNAME_TRIES; n++) {
    const username = usernameCandidate(base, n);
    if (taken.has(username) || !isValidUsername(username) || isReservedAccountUsername(username)) continue;
    tries++;
    try {
      const { id } = await createAuthUser(auth, { ...input, username });
      return { id, username };
    } catch (err) {
      if (await emailInUse(db, input.email)) throw emailTaken();
      if (!(await usernameInUse(db, username))) translateDbError(err, CREATE_ERRORS);
      taken.add(username);
    }
  }
  throw new Error("createAccount: no free username for this email");
}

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

  // R11: a staff account gets its set at creation; no other role ever holds one.
  const setId = data.permissionSetId;
  if (data.role !== "staff") {
    if (!isAbsent(setId)) throw new ValidationError("permissionsStaffOnly");
  } else if (isAbsent(setId)) {
    throw setRequired();
  }
  const setCenterId = data.role === "staff" ? centerId : null;
  if (setCenterId !== null) {
    // Refused before any user row exists; re-locked below when the link is written.
    await db.transaction((tx) => lockGivableSet(tx, actor, setCenterId, setId));
  }

  if (await emailInUse(db, data.email)) throw emailTaken();

  const { id, username } = await createWithGeneratedUsername(db, auth, {
    email: data.email,
    password: data.password,
    name: data.name,
    role: data.role,
    centerId,
    phone: data.phone ?? undefined,
  });

  try {
    await db.transaction(async (tx) => {
      let setName: string | null = null;
      if (setCenterId !== null) {
        const set = await lockGivableSet(tx, actor, setCenterId, setId);
        await tx.update(user).set({ permissionSetId: set.id }).where(eq(user.id, id));
        setName = set.name;
      }
      await recordActivity(tx, {
        actor,
        centerId,
        action: "account.create",
        entity: "account",
        entityId: id,
        details: {
          role: data.role,
          email: data.email,
          username,
          ...(setName !== null ? { set: setName } : {}),
        },
      });
    });
  } catch (err) {
    await db.delete(user).where(eq(user.id, id));
    throw err;
  }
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

  // The sign-in email: a username-made account (synthetic address) may get one, or stay as
  // it is when left empty; a real one can be changed but not emptied.
  let newEmail: string | null = null;
  if (data.email !== undefined) {
    const stored = loaded.row.email;
    if (data.email === "") {
      if (!isSyntheticEmail(stored)) throw new ValidationError("invalid", { email: { code: "required" } });
    } else if (data.email !== stored) {
      if (await emailInUse(db, data.email, target.id)) throw emailTaken();
      newEmail = data.email;
    }
  }

  try {
    await db.transaction(async (tx) => {
      await tx
        .update(user)
        .set({
          name: data.name,
          ...(data.phone !== undefined ? { phone: data.phone } : {}),
          ...(newRole ? { role: newRole } : {}),
          // A manager never holds a set (DB CHECK); manager -> staff starts with none (R11).
          ...(newRole === "manager" ? { permissionSetId: null } : {}),
          ...(newEmail !== null ? { email: newEmail } : {}),
        })
        .where(eq(user.id, target.id));
      await recordActivity(tx, {
        actor,
        centerId: target.centerId,
        action: "account.update",
        entity: "account",
        entityId: target.id,
        details: {
          username: loaded.row.username,
          ...(newRole ? { role: newRole } : {}),
          ...(newEmail !== null ? { email: newEmail } : {}),
        },
      });
    });
  } catch (err) {
    // Taken by another account between the check and the write.
    translateDbError(err, EMAIL_ERRORS);
  }
}

/**
 * Gives a staff account another set (R11: changed, never cleared). Needs `staff.edit` and
 * `canManage` on the stored account, judged on its current set's cells (§12.6); the new set
 * must be valid for the account's branch and givable by the actor.
 */
export async function setAccountPermissionSet(
  db: Db,
  actor: Actor,
  scope: CenterScope,
  id: string,
  setId: unknown,
): Promise<void> {
  const { target, row } = await loadManageable(db, actor, scope, id);
  if (target.role !== "staff" || target.centerId === null) {
    throw new ValidationError("permissionsStaffOnly");
  }
  if (isAbsent(setId)) throw setRequired();
  const centerId = target.centerId;

  await db.transaction(async (tx) => {
    // `canManage` judged the set the account held when loaded; refuse if it changed since.
    const [locked] = await tx
      .select({ role: user.role, setId: user.permissionSetId })
      .from(user)
      .where(eq(user.id, target.id))
      .for("update");
    if (!locked || locked.role !== "staff" || locked.setId !== row.setId) throw new ForbiddenError();
    // Re-judge on the current set's cells as they are now, share-locked so a manager can't
    // add a cell between this check and the commit (§12.6).
    let current: { centerId: string | null; permissions: string[] } | null = null;
    if (locked.setId !== null) {
      const [held] = await tx
        .select({ centerId: permissionSets.centerId, permissions: permissionSets.permissions })
        .from(permissionSets)
        .where(eq(permissionSets.id, locked.setId))
        .for("share");
      current = held ?? null;
    }
    if (!canManage(actor, { ...target, permissions: staffGrants(centerId, current) })) {
      throw new ForbiddenError();
    }
    const set = await lockGivableSet(tx, actor, centerId, setId);
    await tx.update(user).set({ permissionSetId: set.id }).where(eq(user.id, target.id));
    await recordActivity(tx, {
      actor,
      centerId,
      action: "account.permission_set",
      entity: "account",
      entityId: target.id,
      details: { username: row.username, set: set.name },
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
