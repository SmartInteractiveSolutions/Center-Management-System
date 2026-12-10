import { and, eq, inArray, isNull, or, type SQLWrapper } from "drizzle-orm";
import { session, user } from "@/db/schema";
import type { Executor } from "@/db/types";
import { DEACTIVATED_REASON } from "../accounts";

// Student and parent logins follow their record: an inactive or deleted student, or a deleted
// parent, can't sign in. Each ban carries its own reason, and only that reason is ever lifted,
// so a ban set elsewhere (a deactivated account, a deleted branch, a clean-up) is never undone here.
//
// A new-term clean-up (R21) bans, as `term-cleanup`, only the logins that aren't banned at all:
// a login already banned for any reason keeps that reason, and the clean-up's undo lifts only
// `term-cleanup`, so it can never lift a staff deactivation or an inactive or deleted record's ban.
//
// Staff can also deactivate a login on its own (R15), stored as the `deactivated` reason. It
// outranks the record's own reasons: deactivating replaces a `student-*` or `parent-deleted`
// ban, and the record's state never lifts it, so it survives the student being deactivated,
// reactivated, deleted or restored. Reactivating lifts only `deactivated`, and the caller then
// re-derives the record's own ban, so an inactive student's login stays banned.

export const STUDENT_INACTIVE_REASON = "student-inactive";
export const STUDENT_DELETED_REASON = "student-deleted";
export const PARENT_DELETED_REASON = "parent-deleted";
export const TERM_CLEANUP_REASON = "term-cleanup";

export const STUDENT_REASONS = [STUDENT_INACTIVE_REASON, STUDENT_DELETED_REASON] as const;
export const PARENT_REASONS = [PARENT_DELETED_REASON] as const;

/**
 * Bans `userId` with `reason`, replacing only a ban whose reason is in `ours` (never another
 * ban's), and signs it out. No login, nothing to do.
 */
async function banLogin(ex: Executor, userId: string | null, reason: string, ours: readonly string[]): Promise<void> {
  if (!userId) return;
  await ex
    .update(user)
    .set({ banned: true, banReason: reason, banExpires: null })
    .where(
      and(eq(user.id, userId), or(isNull(user.banned), eq(user.banned, false), inArray(user.banReason, [...ours]))),
    );
  await ex.delete(session).where(eq(session.userId, userId));
}

/** Lifts `userId`'s ban only when its reason is one of `reasons`. */
async function liftLoginBan(ex: Executor, userId: string | null, reasons: readonly string[]): Promise<void> {
  if (!userId) return;
  await ex
    .update(user)
    .set({ banned: false, banReason: null, banExpires: null })
    .where(and(eq(user.id, userId), inArray(user.banReason, [...reasons])));
}

/**
 * Sets a student's login ban from the student's state: `student-deleted` while deleted,
 * else `student-inactive` while inactive, else lifted (only those two reasons).
 */
export async function syncStudentLoginBan(
  ex: Executor,
  student: { userId: string | null; status: "active" | "inactive"; deleted: boolean },
): Promise<void> {
  if (student.deleted) return banLogin(ex, student.userId, STUDENT_DELETED_REASON, STUDENT_REASONS);
  if (student.status === "inactive") return banLogin(ex, student.userId, STUDENT_INACTIVE_REASON, STUDENT_REASONS);
  return liftLoginBan(ex, student.userId, STUDENT_REASONS);
}

export async function banDeletedParentLogin(ex: Executor, userId: string | null): Promise<void> {
  return banLogin(ex, userId, PARENT_DELETED_REASON, PARENT_REASONS);
}

export async function liftDeletedParentBan(ex: Executor, userId: string | null): Promise<void> {
  return liftLoginBan(ex, userId, [PARENT_DELETED_REASON]);
}

/**
 * Staff deactivate a login: banned as `deactivated` when it is not banned, or banned only for
 * its record's state (`recordReasons`), and signed out. Any other ban (a deleted branch, a
 * clean-up) is left alone. True when the ban changed.
 */
export async function deactivateLogin(
  ex: Executor,
  userId: string,
  recordReasons: readonly string[],
): Promise<boolean> {
  const changed = await ex
    .update(user)
    .set({ banned: true, banReason: DEACTIVATED_REASON, banExpires: null })
    .where(
      and(
        eq(user.id, userId),
        or(isNull(user.banned), eq(user.banned, false), inArray(user.banReason, [...recordReasons])),
      ),
    )
    .returning({ id: user.id });
  await ex.delete(session).where(eq(session.userId, userId));
  return changed.length > 0;
}

/**
 * Lifts a staff deactivation, and only that; the caller re-derives the record's own ban
 * next (`syncStudentLoginBan`). True when it was deactivated.
 */
export async function reactivateLogin(ex: Executor, userId: string): Promise<boolean> {
  const changed = await ex
    .update(user)
    .set({ banned: false, banReason: null, banExpires: null })
    .where(and(eq(user.id, userId), eq(user.banReason, DEACTIVATED_REASON)))
    .returning({ id: user.id });
  return changed.length > 0;
}

/**
 * A clean-up's ban (R21): every login in `userIds` (a subquery of user ids) that is not banned
 * at all becomes banned as `term-cleanup`; a login banned for any other reason keeps it. Every
 * one of them is signed out, banned before or not.
 */
export async function banTermCleanupLogins(ex: Executor, userIds: SQLWrapper): Promise<void> {
  await ex
    .update(user)
    .set({ banned: true, banReason: TERM_CLEANUP_REASON, banExpires: null })
    .where(and(inArray(user.id, userIds), or(isNull(user.banned), eq(user.banned, false))));
  await ex.delete(session).where(inArray(session.userId, userIds));
}

/** A clean-up's undo: lifts the `term-cleanup` bans of `userIds` (a subquery), and no other ban. */
export async function liftTermCleanupBans(ex: Executor, userIds: SQLWrapper): Promise<void> {
  await ex
    .update(user)
    .set({ banned: false, banReason: null, banExpires: null })
    .where(and(inArray(user.id, userIds), eq(user.banReason, TERM_CLEANUP_REASON)));
}
