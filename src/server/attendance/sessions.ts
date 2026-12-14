import { and, asc, eq, gt, isNull, lt, lte, or } from "drizzle-orm";
import { attendance, classSessions, enrollments, groups, students } from "@/db/schema";
import type { Db, Executor } from "@/db/types";
import { cairoDate } from "@/lib/cairo-today";
import { NotFoundError, ValidationError } from "@/lib/errors";
import { requirePermission } from "@/lib/permissions";
import { recordActivity } from "../activity";
import type { Actor } from "../actor";
import { isUuid, requireWriteCenter, type CenterScope } from "../scope";
import { visibleStudent } from "../students/visible";

// Class sessions (spec 2026-12-14-attendance-design §5.2, §5.4, §5.7): one per group per Cairo
// day, opened for today only. The roster is computed while the session is open; closing writes
// `absent` (method `close`) for roster students with no row, and from then on the rows are the
// truth. Writes need one branch; another branch's session or group is not found.

export type RosterStudent = { studentId: string; name: string; code: string };

/** The session row a write locks: the columns closing needs. */
export type LockedSession = { id: string; centerId: string; groupId: string; date: string; closedAt: Date | null };

/**
 * Who is expected in a group's session on `date` (§5.2, §5.7): enrolment open on that date
 * (`start_date <= date`, `end_date` null or `> date`), student active, not deleted, not hidden
 * by a clean-up. The end date is exclusive: ending sets it to today, and an enrolment ended
 * today drops off today's roster (§5.7). One row per student (an enrolment ended today and
 * reopened today counts once), by name then code. No permission check: callers check and pass their branch.
 */
export async function sessionRoster(
  ex: Executor,
  centerId: string,
  groupId: string,
  date: string,
): Promise<RosterStudent[]> {
  if (!isUuid(centerId) || !isUuid(groupId)) return [];
  return ex
    .selectDistinct({ studentId: students.id, name: students.fullName, code: students.code })
    .from(enrollments)
    .innerJoin(students, and(eq(students.id, enrollments.studentId), eq(students.centerId, enrollments.centerId)))
    .where(
      and(
        eq(enrollments.groupId, groupId),
        eq(enrollments.centerId, centerId),
        lte(enrollments.startDate, date),
        or(isNull(enrollments.endDate), gt(enrollments.endDate, date)),
        eq(students.status, "active"),
        visibleStudent(),
      ),
    )
    .orderBy(asc(students.fullName), asc(students.code), asc(students.id));
}

/**
 * Opens today's (Cairo) session of a group (`attendance.add`), or returns the one already
 * open or closed today. The group must be the branch's (else not found) and active
 * (`groupInactive`). Records `attendance.open` only when it creates the session; two desks
 * opening at once get the same session (the unique `(group_id, date)` decides).
 */
export async function openSession(
  db: Db,
  actor: Actor,
  scope: CenterScope,
  groupId: string,
  now: Date = new Date(),
): Promise<{ sessionId: string }> {
  requirePermission(actor, "attendance.add");
  const centerId = requireWriteCenter(scope);
  if (!isUuid(groupId)) throw new NotFoundError();
  const date = cairoDate(now);
  return db.transaction(async (tx) => {
    const [g] = await tx
      .select({ id: groups.id, active: groups.active })
      .from(groups)
      .where(and(eq(groups.id, groupId), eq(groups.centerId, centerId)));
    if (!g) throw new NotFoundError();
    if (!g.active) throw new ValidationError("groupInactive");

    const [created] = await tx
      .insert(classSessions)
      .values({ centerId, groupId: g.id, date, openedBy: actor.userId, openedAt: now })
      .onConflictDoNothing({ target: [classSessions.groupId, classSessions.date] })
      .returning({ id: classSessions.id });
    if (created) {
      await recordActivity(tx, {
        actor,
        centerId,
        action: "attendance.open",
        entity: "class_session",
        entityId: created.id,
        details: { groupId: g.id, date },
      });
      return { sessionId: created.id };
    }
    const [existing] = await tx
      .select({ id: classSessions.id })
      .from(classSessions)
      .where(and(eq(classSessions.groupId, g.id), eq(classSessions.date, date), eq(classSessions.centerId, centerId)));
    if (!existing) throw new NotFoundError();
    return { sessionId: existing.id };
  });
}

/** The branch's session, locked `FOR UPDATE`; missing, malformed or another branch's is not found. */
export async function lockSession(ex: Executor, centerId: string, sessionId: string): Promise<LockedSession> {
  if (!isUuid(sessionId)) throw new NotFoundError();
  const s = await findLockedSession(ex, centerId, sessionId);
  if (!s) throw new NotFoundError();
  return s;
}

async function findLockedSession(ex: Executor, centerId: string, sessionId: string): Promise<LockedSession | null> {
  const [s] = await ex
    .select({
      id: classSessions.id,
      centerId: classSessions.centerId,
      groupId: classSessions.groupId,
      date: classSessions.date,
      closedAt: classSessions.closedAt,
    })
    .from(classSessions)
    .where(and(eq(classSessions.id, sessionId), eq(classSessions.centerId, centerId)))
    .for("update");
  return s ?? null;
}

/**
 * Closes a locked open session: `absent` rows (method `close`) for roster students with no
 * row (a row written meanwhile wins: ON CONFLICT DO NOTHING), then `closed_at`. Returns how
 * many were marked absent.
 */
async function closeLocked(ex: Executor, s: LockedSession, closedBy: string | null, now: Date): Promise<number> {
  const roster = await sessionRoster(ex, s.centerId, s.groupId, s.date);
  let markedAbsent = 0;
  if (roster.length > 0) {
    const inserted = await ex
      .insert(attendance)
      .values(
        roster.map((r) => ({
          centerId: s.centerId,
          sessionId: s.id,
          studentId: r.studentId,
          status: "absent" as const,
          method: "close" as const,
          guest: false,
          markedBy: closedBy,
          markedAt: now,
        })),
      )
      .onConflictDoNothing({ target: [attendance.sessionId, attendance.studentId] })
      .returning({ id: attendance.id });
    markedAbsent = inserted.length;
  }
  await ex
    .update(classSessions)
    .set({ closedBy, closedAt: now })
    .where(and(eq(classSessions.id, s.id), eq(classSessions.centerId, s.centerId)));
  return markedAbsent;
}

/**
 * Closes a session (`attendance.add`): the roster students with no row are marked absent.
 * Closing a closed session changes nothing and returns 0. Records `attendance.close`.
 */
export async function closeSession(
  db: Db,
  actor: Actor,
  scope: CenterScope,
  sessionId: string,
  now: Date = new Date(),
): Promise<{ markedAbsent: number }> {
  requirePermission(actor, "attendance.add");
  const centerId = requireWriteCenter(scope);
  return db.transaction(async (tx) => {
    const s = await lockSession(tx, centerId, sessionId);
    if (s.closedAt !== null) return { markedAbsent: 0 };
    const markedAbsent = await closeLocked(tx, s, actor.userId, now);
    await recordActivity(tx, {
      actor,
      centerId,
      action: "attendance.close",
      entity: "class_session",
      entityId: s.id,
      details: { groupId: s.groupId, date: s.date, markedAbsent },
    });
    return { markedAbsent };
  });
}

/**
 * Reopens a closed session (`attendance.edit`), on its own Cairo day only (`reopenPastDay`).
 * The rows closing wrote stay; a scan upgrades them. Already open: nothing changes, nothing
 * is recorded. Records `attendance.reopen`.
 */
export async function reopenSession(
  db: Db,
  actor: Actor,
  scope: CenterScope,
  sessionId: string,
  now: Date = new Date(),
): Promise<void> {
  requirePermission(actor, "attendance.edit");
  const centerId = requireWriteCenter(scope);
  await db.transaction(async (tx) => {
    const s = await lockSession(tx, centerId, sessionId);
    if (s.closedAt === null) return;
    if (s.date !== cairoDate(now)) throw new ValidationError("reopenPastDay");
    await tx
      .update(classSessions)
      .set({ closedBy: null, closedAt: null })
      .where(and(eq(classSessions.id, s.id), eq(classSessions.centerId, centerId)));
    await recordActivity(tx, {
      actor,
      centerId,
      action: "attendance.reopen",
      entity: "class_session",
      entityId: s.id,
      details: { groupId: s.groupId, date: s.date },
    });
  });
}

/**
 * The daily cron (§5.7): closes every open session dated before Cairo today, in all branches,
 * as closing does, with `closed_by` and `marked_by` null. One transaction per session; one
 * `attendance.autoClose` activity row (no actor) per session closed. No permission check:
 * only the cron route calls it.
 */
export async function closeStaleSessions(db: Db, now: Date = new Date()): Promise<{ closed: number }> {
  const today = cairoDate(now);
  const stale = await db
    .select({ id: classSessions.id, centerId: classSessions.centerId })
    .from(classSessions)
    .where(and(isNull(classSessions.closedAt), lt(classSessions.date, today)))
    .orderBy(asc(classSessions.date), asc(classSessions.id));
  let closed = 0;
  for (const { id, centerId } of stale) {
    const done = await db.transaction(async (tx) => {
      // Gone (a branch purge) or closed since the list was read: skip it.
      const s = await findLockedSession(tx, centerId, id);
      if (!s || s.closedAt !== null) return false;
      const markedAbsent = await closeLocked(tx, s, null, now);
      await recordActivity(tx, {
        actor: null,
        centerId,
        action: "attendance.autoClose",
        entity: "class_session",
        entityId: s.id,
        details: { groupId: s.groupId, date: s.date, markedAbsent },
      });
      return true;
    });
    if (done) closed++;
  }
  return { closed };
}
