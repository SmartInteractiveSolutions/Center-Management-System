import { and, count, desc, eq, inArray } from "drizzle-orm";
import {
  attendance,
  classSessions,
  groups,
  levels,
  students,
  subjects,
  teachers,
  type AttendanceStatus,
} from "@/db/schema";
import type { Db } from "@/db/types";
import { NotFoundError } from "@/lib/errors";
import { requirePermission } from "@/lib/permissions";
import type { Actor } from "../actor";
import { centerFilter, isUuid, type CenterScope } from "../scope";
import { groupParts, toGroupParts, type GroupNameParts } from "../students/enrollments";
import { notHiddenStudent } from "../students/visible";

// Attendance history (spec 2026-12-14-attendance-design §5.3): a student's rows on the profile's
// «الحضور» tab and a group's sessions on its page. Both need `attendance.view`, read through
// the scope (so "All branches" reads them), newest first, and leave out students hidden by a
// clean-up. Neither shows a row's time: after close, a change rewrites `marked_at` (§5.7).

export type StatusCounts = Record<AttendanceStatus, number>;

export type StudentAttendanceRow = {
  sessionId: string;
  /** The session's Cairo date, `YYYY-MM-DD`. */
  date: string;
  groupId: string;
  /** The group's name parts; the client builds the name in its language. */
  group: GroupNameParts;
  status: AttendanceStatus;
  guest: boolean;
};

export type StudentAttendance = { rows: StudentAttendanceRow[]; counts: StatusCounts };

/** One session of a group. Status counts are roster rows; `guests` counts guest rows (as the register does). */
export type GroupSessionRow = {
  sessionId: string;
  date: string;
  closed: boolean;
  present: number;
  late: number;
  absent: number;
  excused: number;
  guests: number;
};

const zero = (): StatusCounts => ({ present: 0, late: 0, absent: 0, excused: 0 });

/**
 * A student's attendance rows (`attendance.view`), newest first, with counts by status over
 * all of them (guest rows included: they attended). Another branch's student, one hidden by a
 * clean-up or a malformed id is not found.
 */
export async function studentAttendance(
  db: Db,
  actor: Actor,
  scope: CenterScope,
  studentId: string,
): Promise<StudentAttendance> {
  requirePermission(actor, "attendance.view");
  if (!isUuid(studentId)) throw new NotFoundError();
  const [s] = await db
    .select({ id: students.id, centerId: students.centerId })
    .from(students)
    .where(and(eq(students.id, studentId), centerFilter(students.centerId, scope), notHiddenStudent()));
  if (!s) throw new NotFoundError();

  const found = await db
    .select({
      sessionId: classSessions.id,
      date: classSessions.date,
      groupId: groups.id,
      status: attendance.status,
      guest: attendance.guest,
      ...groupParts,
    })
    .from(attendance)
    .innerJoin(
      classSessions,
      and(eq(classSessions.id, attendance.sessionId), eq(classSessions.centerId, attendance.centerId)),
    )
    .innerJoin(groups, and(eq(groups.id, classSessions.groupId), eq(groups.centerId, classSessions.centerId)))
    .innerJoin(levels, and(eq(levels.id, groups.levelId), eq(levels.centerId, groups.centerId)))
    .innerJoin(subjects, and(eq(subjects.id, groups.subjectId), eq(subjects.centerId, groups.centerId)))
    .innerJoin(teachers, and(eq(teachers.id, groups.teacherId), eq(teachers.centerId, groups.centerId)))
    .where(and(eq(attendance.studentId, s.id), eq(attendance.centerId, s.centerId)))
    .orderBy(desc(classSessions.date), desc(groups.startTime), desc(classSessions.id));

  const counts = zero();
  const rows = found.map((r) => {
    counts[r.status]++;
    return {
      sessionId: r.sessionId,
      date: r.date,
      groupId: r.groupId,
      group: toGroupParts(r),
      status: r.status,
      guest: r.guest,
    };
  });
  return { rows, counts };
}

/**
 * A group's sessions (`attendance.view`), newest first, with counts of their rows: present,
 * late, absent and excused of the roster, and guests apart. An open session counts only the
 * rows written so far. Another branch's group or a malformed id is not found.
 */
export async function groupSessions(
  db: Db,
  actor: Actor,
  scope: CenterScope,
  groupId: string,
): Promise<GroupSessionRow[]> {
  requirePermission(actor, "attendance.view");
  if (!isUuid(groupId)) throw new NotFoundError();
  const [g] = await db
    .select({ id: groups.id, centerId: groups.centerId })
    .from(groups)
    .where(and(eq(groups.id, groupId), centerFilter(groups.centerId, scope)));
  if (!g) throw new NotFoundError();

  const sessions = await db
    .select({ id: classSessions.id, date: classSessions.date, closedAt: classSessions.closedAt })
    .from(classSessions)
    .where(and(eq(classSessions.groupId, g.id), eq(classSessions.centerId, g.centerId)))
    .orderBy(desc(classSessions.date), desc(classSessions.id));
  if (sessions.length === 0) return [];

  const tallies = await db
    .select({ sessionId: attendance.sessionId, status: attendance.status, guest: attendance.guest, n: count() })
    .from(attendance)
    .innerJoin(students, and(eq(students.id, attendance.studentId), eq(students.centerId, attendance.centerId)))
    .where(
      and(
        inArray(
          attendance.sessionId,
          sessions.map((s) => s.id),
        ),
        eq(attendance.centerId, g.centerId),
        notHiddenStudent(),
      ),
    )
    .groupBy(attendance.sessionId, attendance.status, attendance.guest);

  const bySession = new Map<string, GroupSessionRow>(
    sessions.map((s) => [
      s.id,
      { sessionId: s.id, date: s.date, closed: s.closedAt !== null, ...zero(), guests: 0 },
    ]),
  );
  for (const t of tallies) {
    const row = bySession.get(t.sessionId);
    if (!row) continue;
    if (t.guest) row.guests += t.n;
    else row[t.status] += t.n;
  }
  return sessions.map((s) => bySession.get(s.id)!);
}
