import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { parents, students, user } from "@/db/schema";
import type { Db, Executor } from "@/db/types";
import { NotFoundError, ValidationError } from "@/lib/errors";
import { requirePermission } from "@/lib/permissions";
import { parentUsername, parseScannedCode, studentUsername, withUsernameSuffix } from "@/lib/student-code";
import { DEACTIVATED_REASON } from "../accounts";
import { recordActivity } from "../activity";
import type { Actor } from "../actor";
import type { Auth } from "../auth-config";
import { createAuthUser } from "../auth-users";
import { assertInScope, centerFilter, isUuid, type CenterScope } from "../scope";
import { parseInput } from "../validate";
import { branchPrefix } from "./cards";
import {
  PARENT_REASONS,
  STUDENT_REASONS,
  banDeletedParentLogin,
  deactivateLogin,
  reactivateLogin,
  syncStudentLoginBan,
} from "./login-bans";
import { notHiddenStudent, visibleParent } from "./visible";

// Student and parent logins (spec §7): created on demand from the profile or the parent page,
// with a password the creator sets; reset and deactivated like staff accounts. The username
// is made once, when the login is created, and never renamed (a parent's later phone change
// leaves it). The password is never stored in plain text, logged or put in the activity.

export type LoginKind = "student" | "parent";

const PERMISSION = { student: "students.edit", parent: "parents.edit" } as const;

/** The most suffixed attempts: `base`, then `base_2` to `base_9`. */
const USERNAME_ATTEMPTS = 9;

const passwordSchema = z.object({
  password: z.string("passwordLength").min(8, "passwordLength").max(128, "passwordLength"),
});

/** The record a login belongs to: a student or a parent of the scope. */
type Holder = {
  kind: LoginKind;
  id: string;
  centerId: string;
  userId: string | null;
  /** For the login's display name. */
  name: string;
  /** The student's code, or the parent's phone (digits). */
  key: string;
  /** Students only: the state its own ban follows. */
  status: "active" | "inactive";
  deleted: boolean;
};

/**
 * A student (not hidden by a clean-up; deleted or not) or a visible parent of the scope,
 * locked `FOR UPDATE` when `lock`. Anything else, another branch's included, is not found.
 */
async function loadHolder(ex: Executor, scope: CenterScope, kind: LoginKind, id: string, lock: boolean): Promise<Holder> {
  if (!isUuid(id)) throw new NotFoundError();
  let holder: Holder | undefined;
  if (kind === "student") {
    const query = ex
      .select({
        id: students.id,
        centerId: students.centerId,
        userId: students.userId,
        name: students.fullName,
        key: students.code,
        status: students.status,
        deletedAt: students.deletedAt,
      })
      .from(students)
      .where(and(eq(students.id, id), centerFilter(students.centerId, scope), notHiddenStudent()));
    const [row] = lock ? await query.for("update") : await query;
    if (row) {
      const { deletedAt, ...rest } = row;
      holder = { kind, ...rest, deleted: deletedAt !== null };
    }
  } else {
    const query = ex
      .select({
        id: parents.id,
        centerId: parents.centerId,
        userId: parents.userId,
        name: parents.name,
        key: parents.phone,
        deletedAt: parents.deletedAt,
      })
      .from(parents)
      .where(and(eq(parents.id, id), centerFilter(parents.centerId, scope), visibleParent()));
    const [row] = lock ? await query.for("update") : await query;
    if (row) {
      const { deletedAt, ...rest } = row;
      holder = { kind, ...rest, status: "active", deleted: deletedAt !== null };
    }
  }
  if (!holder) throw new NotFoundError();
  assertInScope(scope, holder.centerId);
  return holder;
}

/** The holder's login's username; a dangling link reads as no login. */
async function loginUsername(ex: Executor, holder: Holder): Promise<{ userId: string; username: string }> {
  if (!holder.userId) throw new ValidationError("noLogin");
  const [row] = await ex.select({ username: user.username }).from(user).where(eq(user.id, holder.userId));
  if (!row) throw new ValidationError("noLogin");
  return { userId: holder.userId, username: row.username };
}

/** `m000123` for a student, `m01012345678` for a parent: the branch's letters, lower case. */
async function baseUsername(ex: Executor, holder: Holder): Promise<string> {
  if (holder.kind === "student") {
    const parsed = parseScannedCode(holder.key);
    if (!parsed) throw new Error(`student ${holder.id} has a malformed code`);
    return studentUsername(parsed.prefix, parsed.number);
  }
  return parentUsername(await branchPrefix(ex, holder.centerId), holder.key);
}

async function usernameTaken(db: Db, username: string): Promise<boolean> {
  const [row] = await db.select({ id: user.id }).from(user).where(eq(user.username, username)).limit(1);
  return !!row;
}

/** Re-applies the holder's own ban (an inactive or deleted student, a deleted parent). */
async function syncOwnBan(ex: Executor, holder: Holder, userId: string): Promise<void> {
  if (holder.kind === "student") {
    await syncStudentLoginBan(ex, { userId, status: holder.status, deleted: holder.deleted });
  } else if (holder.deleted) {
    await banDeletedParentLogin(ex, userId);
  }
}

async function createLinkedLogin(
  db: Db,
  auth: Auth,
  actor: Actor,
  scope: CenterScope,
  kind: LoginKind,
  id: string,
  input: unknown,
): Promise<{ username: string }> {
  requirePermission(actor, PERMISSION[kind]);
  const { password } = parseInput(passwordSchema, input);
  const holder = await loadHolder(db, scope, kind, id, false);
  if (holder.userId) throw new ValidationError("loginExists");

  // The generated name, or `_2`..`_9` when it is taken; checked first, and again when the
  // insert fails, so a name taken meanwhile moves on to the next suffix.
  const base = await baseUsername(db, holder);
  let created: { id: string; username: string } | null = null;
  for (let attempt = 1; attempt <= USERNAME_ATTEMPTS && !created; attempt++) {
    const username = withUsernameSuffix(base, attempt);
    if (await usernameTaken(db, username)) continue;
    try {
      const { id: userId } = await createAuthUser(auth, {
        username,
        password,
        name: holder.name,
        role: kind,
        centerId: holder.centerId,
      });
      created = { id: userId, username };
    } catch (err) {
      if (!(await usernameTaken(db, username))) throw err;
    }
  }
  if (!created) throw new ValidationError("usernameTaken");
  const login = created;

  try {
    await db.transaction(async (tx) => {
      // Locked, so two desks creating one login at once leave one link, and one account.
      const locked = await loadHolder(tx, scope, kind, holder.id, true);
      if (locked.userId) throw new ValidationError("loginExists");
      if (kind === "student") {
        await tx
          .update(students)
          .set({ userId: login.id })
          .where(and(eq(students.id, locked.id), eq(students.centerId, locked.centerId)));
      } else {
        await tx
          .update(parents)
          .set({ userId: login.id })
          .where(and(eq(parents.id, locked.id), eq(parents.centerId, locked.centerId)));
      }
      await syncOwnBan(tx, locked, login.id);
      await recordActivity(tx, {
        actor,
        centerId: locked.centerId,
        action: "login.create",
        entity: kind,
        entityId: locked.id,
        details: { kind, username: login.username },
      });
    });
  } catch (err) {
    await db.delete(user).where(eq(user.id, login.id));
    throw err;
  }
  return { username: login.username };
}

/**
 * A login for the student (`students.edit`): username `m000123` from the student's ID (or
 * `m000123_2`..`_9` when taken, then `usernameTaken`), role `student`, the student's branch,
 * the student's name. An inactive or deleted student's login starts banned. `loginExists`
 * when the student has one. Records `login.create` with `{ kind, username }`.
 */
export function createStudentLogin(
  db: Db,
  auth: Auth,
  actor: Actor,
  scope: CenterScope,
  studentId: string,
  input: unknown,
): Promise<{ username: string }> {
  return createLinkedLogin(db, auth, actor, scope, "student", studentId, input);
}

/** A login for the parent (`parents.edit`): username `m01012345678` from the phone now, role `parent`. */
export function createParentLogin(
  db: Db,
  auth: Auth,
  actor: Actor,
  scope: CenterScope,
  parentId: string,
  input: unknown,
): Promise<{ username: string }> {
  return createLinkedLogin(db, auth, actor, scope, "parent", parentId, input);
}

/**
 * A new password for the student's or parent's login (`students.edit` or `parents.edit`),
 * signed out everywhere. `noLogin` when there is none. Records `login.password_reset`.
 */
export async function resetLinkedLoginPassword(
  db: Db,
  auth: Auth,
  actor: Actor,
  scope: CenterScope,
  kind: LoginKind,
  id: string,
  input: unknown,
): Promise<void> {
  requirePermission(actor, PERMISSION[kind]);
  const { password } = parseInput(passwordSchema, input);
  const holder = await loadHolder(db, scope, kind, id, false);
  const login = await loginUsername(db, holder);
  const ctx = await auth.$context;
  await ctx.internalAdapter.updatePassword(login.userId, await ctx.password.hash(password));
  await ctx.internalAdapter.deleteUserSessions(login.userId);
  await recordActivity(db, {
    actor,
    centerId: holder.centerId,
    action: "login.password_reset",
    entity: kind,
    entityId: holder.id,
    details: { kind, username: login.username },
  });
}

/**
 * What `setLinkedLoginActive` did: `changed`; `unchanged` (it was already so); or
 * `bannedElsewhere`, a deactivation that changed nothing because the login is already banned
 * for a reason set elsewhere (a deleted branch, a clean-up), which it never replaces.
 */
export type LoginActiveOutcome = "changed" | "unchanged" | "bannedElsewhere";

/**
 * Deactivates or reactivates the student's or parent's login (`students.edit` or
 * `parents.edit`), as the staff accounts screen does, with the `deactivated` reason. A
 * deactivation outlives the record's own bans (see ./login-bans), and reactivating then
 * re-applies them, so an inactive or deleted student's login stays banned. A ban set
 * elsewhere is never replaced. Only a change is recorded.
 */
export async function setLinkedLoginActive(
  db: Db,
  actor: Actor,
  scope: CenterScope,
  kind: LoginKind,
  id: string,
  active: boolean,
): Promise<LoginActiveOutcome> {
  requirePermission(actor, PERMISSION[kind]);
  return db.transaction(async (tx) => {
    const holder = await loadHolder(tx, scope, kind, id, true);
    const login = await loginUsername(tx, holder);
    let changed: boolean;
    if (active) {
      changed = await reactivateLogin(tx, login.userId);
      if (changed) await syncOwnBan(tx, holder, login.userId);
    } else {
      changed = await deactivateLogin(tx, login.userId, kind === "student" ? STUDENT_REASONS : PARENT_REASONS);
    }
    if (!changed) {
      if (active) return "unchanged";
      const [u] = await tx.select({ banReason: user.banReason }).from(user).where(eq(user.id, login.userId));
      return u?.banReason === DEACTIVATED_REASON ? "unchanged" : "bannedElsewhere";
    }
    await recordActivity(tx, {
      actor,
      centerId: holder.centerId,
      action: active ? "login.activate" : "login.deactivate",
      entity: kind,
      entityId: holder.id,
      details: { kind, username: login.username },
    });
    return "changed";
  });
}
