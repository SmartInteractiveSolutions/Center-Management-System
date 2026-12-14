import { and, asc, eq, inArray, sql } from "drizzle-orm";
import {
  attendance,
  classSessions,
  groupPauses,
  groups,
  levels,
  rooms,
  students,
  subjects,
  teachers,
  type AttendanceMethod,
  type AttendanceStatus,
} from "@/db/schema";
import type { Db, Executor } from "@/db/types";
import { isOnNow } from "@/lib/attendance/time";
import { cairoDate, cairoToday } from "@/lib/cairo-today";
import { ForbiddenError, NotFoundError } from "@/lib/errors";
import { canAny } from "@/lib/permissions";
import type { Actor } from "../actor";
import { centerFilter, isUuid, requireWriteCenter, type CenterScope } from "../scope";
import { hhmm } from "../setup/groups";
import { groupParts, toGroupParts } from "../students/enrollments";
import { notHiddenStudent } from "../students/visible";
import { sessionRoster } from "./sessions";

// What the front desk reads (spec 2026-12-14-attendance-design §5.3, §5.7): a session's
// register and the branch's attendance home. While a session is open its register is the
// live roster plus everyone with a row; once closed, the rows alone. Students hidden by a
// clean-up are left out of both.

export type GroupParts = ReturnType<typeof toGroupParts>;

export type RegisterRow = {
  studentId: string;
  name: string;
  code: string;
  /** Null: on the roster, not marked yet (open sessions only). */
  status: AttendanceStatus | null;
  method: AttendanceMethod | null;
  guest: boolean;
  /** ISO timestamp; null when not marked. */
  markedAt: string | null;
};

/**
 * Status counts are of roster rows (`guest` false); `guests` counts guest rows whatever their
 * status. `roster` is every non-guest row, marked or not, so "present / roster" adds up.
 */
export type RegisterCounts = {
  present: number;
  late: number;
  absent: number;
  excused: number;
  notYet: number;
  roster: number;
  guests: number;
};

export type Register = {
  session: { id: string; groupId: string; date: string; closed: boolean; closedAutomatically: boolean };
  group: GroupParts & { startTime: string; endTime: string; roomName: string };
  rows: RegisterRow[];
  counts: RegisterCounts;
};

export type BoardGroup = GroupParts & {
  groupId: string;
  startTime: string;
  endTime: string;
  roomName: string;
  pausedThisMonth: boolean;
  /** Today's session; `present` counts present and late roster rows. */
  session: null | { id: string; closed: boolean; present: number; absent: number; roster: number };
};

export type TodayBoard = { date: string; onNow: BoardGroup | null; today: BoardGroup[]; others: BoardGroup[] };

type Mark = { studentId: string; status: AttendanceStatus; guest: boolean };

/** Roster students with no row. A student with a row shows under that row, even a guest row (§5.7). */
function unmarkedOf<R extends { studentId: string }>(marks: Mark[], roster: R[]): R[] {
  const marked = new Set(marks.map((m) => m.studentId));
  return roster.filter((r) => !marked.has(r.studentId));
}

function tally(marks: Mark[], unmarked: number): RegisterCounts {
  const counts: RegisterCounts = { present: 0, late: 0, absent: 0, excused: 0, notYet: unmarked, roster: unmarked, guests: 0 };
  for (const m of marks) {
    if (m.guest) {
      counts.guests++;
      continue;
    }
    counts.roster++;
    counts[m.status]++;
  }
  return counts;
}

/** The rows of `sessionIds` whose students aren't hidden by a clean-up. */
function marksOf(ex: Executor, centerId: string, sessionIds: string[]) {
  return ex
    .select({
      sessionId: attendance.sessionId,
      studentId: attendance.studentId,
      name: students.fullName,
      code: students.code,
      status: attendance.status,
      method: attendance.method,
      guest: attendance.guest,
      markedAt: attendance.markedAt,
    })
    .from(attendance)
    .innerJoin(students, and(eq(students.id, attendance.studentId), eq(students.centerId, attendance.centerId)))
    .where(and(inArray(attendance.sessionId, sessionIds), eq(attendance.centerId, centerId), notHiddenStudent()));
}

const byName = (a: { name: string; code: string }, b: { name: string; code: string }) =>
  a.name.localeCompare(b.name, "ar") || a.code.localeCompare(b.code);

/**
 * One session's register (`attendance.add` or `.view`). Reads through the scope, so "All
 * branches" can read a register; another branch's session id is not found.
 */
export async function getRegister(db: Db, actor: Actor, scope: CenterScope, sessionId: string): Promise<Register> {
  if (!canAny(actor, ["attendance.add", "attendance.view"])) throw new ForbiddenError();
  if (!isUuid(sessionId)) throw new NotFoundError();
  const [s] = await db
    .select({
      id: classSessions.id,
      centerId: classSessions.centerId,
      groupId: classSessions.groupId,
      date: classSessions.date,
      closedBy: classSessions.closedBy,
      closedAt: classSessions.closedAt,
      endTime: groups.endTime,
      roomName: rooms.name,
      ...groupParts,
    })
    .from(classSessions)
    .innerJoin(groups, and(eq(groups.id, classSessions.groupId), eq(groups.centerId, classSessions.centerId)))
    .innerJoin(levels, and(eq(levels.id, groups.levelId), eq(levels.centerId, groups.centerId)))
    .innerJoin(subjects, and(eq(subjects.id, groups.subjectId), eq(subjects.centerId, groups.centerId)))
    .innerJoin(teachers, and(eq(teachers.id, groups.teacherId), eq(teachers.centerId, groups.centerId)))
    .innerJoin(rooms, and(eq(rooms.id, groups.roomId), eq(rooms.centerId, groups.centerId)))
    .where(and(eq(classSessions.id, sessionId), centerFilter(classSessions.centerId, scope)));
  if (!s) throw new NotFoundError();

  const closed = s.closedAt !== null;
  const [marks, roster] = await Promise.all([
    marksOf(db, s.centerId, [s.id]),
    closed ? Promise.resolve([]) : sessionRoster(db, s.centerId, s.groupId, s.date),
  ]);
  const unmarked = unmarkedOf(marks, roster);
  const rows: RegisterRow[] = [
    ...marks.map((m) => ({
      studentId: m.studentId,
      name: m.name,
      code: m.code,
      status: m.status,
      method: m.method,
      guest: m.guest,
      markedAt: m.markedAt.toISOString(),
    })),
    ...unmarked.map((r) => ({
      studentId: r.studentId,
      name: r.name,
      code: r.code,
      status: null,
      method: null,
      guest: false,
      markedAt: null,
    })),
  ].sort(byName);

  return {
    session: {
      id: s.id,
      groupId: s.groupId,
      date: s.date,
      closed,
      // The cron closes with no one; a person's close keeps their id.
      closedAutomatically: closed && s.closedBy === null,
    },
    group: { ...toGroupParts(s), endTime: hhmm(s.endTime), roomName: s.roomName },
    rows,
    counts: tally(marks, unmarked.length),
  };
}

/**
 * The attendance home (`attendance.add` or `.view`, one branch): the branch's active groups,
 * those meeting today (Cairo weekday) by start time and the rest, with today's session counts.
 * `onNow` is the first of today's groups whose window `[start − 30 min, end]` holds `now`.
 */
export async function todayBoard(db: Db, actor: Actor, scope: CenterScope, now: Date = new Date()): Promise<TodayBoard> {
  if (!canAny(actor, ["attendance.add", "attendance.view"])) throw new ForbiddenError();
  const centerId = requireWriteCenter(scope);
  const date = cairoDate(now);
  const { weekday, month } = cairoToday(now);
  const rows = await db
    .select({
      groupId: groups.id,
      ...groupParts,
      endTime: groups.endTime,
      roomName: rooms.name,
      pausedThisMonth: sql<boolean>`exists (
        select 1 from ${groupPauses}
        where ${groupPauses.groupId} = ${groups.id} and ${groupPauses.centerId} = ${groups.centerId}
          and ${groupPauses.fromMonth} <= ${month} and ${month} <= ${groupPauses.toMonth}
      )`,
      sessionId: classSessions.id,
      closedAt: classSessions.closedAt,
    })
    .from(groups)
    .innerJoin(levels, and(eq(levels.id, groups.levelId), eq(levels.centerId, groups.centerId)))
    .innerJoin(subjects, and(eq(subjects.id, groups.subjectId), eq(subjects.centerId, groups.centerId)))
    .innerJoin(teachers, and(eq(teachers.id, groups.teacherId), eq(teachers.centerId, groups.centerId)))
    .innerJoin(rooms, and(eq(rooms.id, groups.roomId), eq(rooms.centerId, groups.centerId)))
    .leftJoin(
      classSessions,
      and(
        eq(classSessions.groupId, groups.id),
        eq(classSessions.centerId, groups.centerId),
        eq(classSessions.date, date),
      ),
    )
    .where(and(eq(groups.centerId, centerId), eq(groups.active, true)))
    .orderBy(asc(groups.startTime), asc(groups.id));

  const sessionIds = rows.flatMap((r) => (r.sessionId ? [r.sessionId] : []));
  const marks = sessionIds.length ? await marksOf(db, centerId, sessionIds) : [];
  const counts = new Map<string, RegisterCounts>();
  for (const r of rows) {
    if (!r.sessionId) continue;
    const own = marks.filter((m) => m.sessionId === r.sessionId);
    const roster = r.closedAt === null ? await sessionRoster(db, centerId, r.groupId, date) : [];
    counts.set(r.sessionId, tally(own, unmarkedOf(own, roster).length));
  }

  const today: BoardGroup[] = [];
  const others: BoardGroup[] = [];
  for (const r of rows) {
    const c = r.sessionId ? counts.get(r.sessionId)! : null;
    const g: BoardGroup = {
      ...toGroupParts(r),
      groupId: r.groupId,
      endTime: hhmm(r.endTime),
      roomName: r.roomName,
      pausedThisMonth: Boolean(r.pausedThisMonth),
      session:
        r.sessionId && c
          ? { id: r.sessionId, closed: r.closedAt !== null, present: c.present + c.late, absent: c.absent, roster: c.roster }
          : null,
    };
    (r.weekdays.includes(weekday) ? today : others).push(g);
  }
  return { date, onNow: today.find((g) => isOnNow(g, now)) ?? null, today, others };
}
