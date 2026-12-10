import { and, eq, inArray, isNull, or } from "drizzle-orm";
import { session, user } from "@/db/schema";
import type { Executor } from "@/db/types";

// Student and parent logins follow their record: an inactive or deleted student, or a deleted
// parent, can't sign in. Each ban carries its own reason, and only that reason is ever lifted,
// so a ban set elsewhere (a deactivated account, a deleted branch, a clean-up) is never undone here.

export const STUDENT_INACTIVE_REASON = "student-inactive";
export const STUDENT_DELETED_REASON = "student-deleted";
export const PARENT_DELETED_REASON = "parent-deleted";

const STUDENT_REASONS = [STUDENT_INACTIVE_REASON, STUDENT_DELETED_REASON] as const;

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
  return banLogin(ex, userId, PARENT_DELETED_REASON, [PARENT_DELETED_REASON]);
}

export async function liftDeletedParentBan(ex: Executor, userId: string | null): Promise<void> {
  return liftLoginBan(ex, userId, [PARENT_DELETED_REASON]);
}
