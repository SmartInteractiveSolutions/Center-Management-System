import { and, asc, eq, sql } from "drizzle-orm";
import { groupPauses, groups, levels, rooms, subjects, teachers } from "@/db/schema";
import type { Db } from "@/db/types";
import { cairoToday } from "@/lib/cairo-today";
import { can, canAny } from "@/lib/permissions";
import type { Actor } from "../actor";
import { centerFilter, type CenterScope } from "../scope";
import { groupOccupancy } from "../students/enrollments";
import { hhmm } from "./groups";

export { cairoToday };

type Named = { name: string; nameEn: string | null };

export type TodaySession = {
  groupId: string;
  /** Null for an actor with `rooms.view` but not `groups.view`: they see room, time and counts only. */
  level: Named | null;
  subject: Named | null;
  teacher: Named | null;
  room: { name: string; capacity: number };
  startTime: string;
  endTime: string;
  /** Open enrolments of visible, active students (what rosters count). */
  enrolled: number;
};

/**
 * Active groups meeting today (Cairo) that aren't paused this month, earliest first. `[]` without
 * `groups.view` or `rooms.view`; with `rooms.view` alone the group, subject and teacher are left out.
 */
export async function todaySessions(db: Db, actor: Actor, scope: CenterScope, now: Date = new Date()): Promise<TodaySession[]> {
  if (!canAny(actor, ["groups.view", "rooms.view"])) return [];
  const detail = can(actor, "groups.view");
  const { weekday, month } = cairoToday(now);
  const rows = await db
    .select({
      groupId: groups.id,
      levelName: levels.name,
      levelNameEn: levels.nameEn,
      subjectName: subjects.name,
      subjectNameEn: subjects.nameEn,
      teacherName: teachers.name,
      teacherNameEn: teachers.nameEn,
      roomName: rooms.name,
      roomCapacity: rooms.capacity,
      startTime: groups.startTime,
      endTime: groups.endTime,
    })
    .from(groups)
    .innerJoin(levels, and(eq(levels.id, groups.levelId), eq(levels.centerId, groups.centerId)))
    .innerJoin(subjects, and(eq(subjects.id, groups.subjectId), eq(subjects.centerId, groups.centerId)))
    .innerJoin(teachers, and(eq(teachers.id, groups.teacherId), eq(teachers.centerId, groups.centerId)))
    .innerJoin(rooms, and(eq(rooms.id, groups.roomId), eq(rooms.centerId, groups.centerId)))
    .where(
      and(
        centerFilter(groups.centerId, scope),
        eq(groups.active, true),
        sql`${weekday}::smallint = ANY(${groups.weekdays})`,
        sql`not exists (
          select 1 from ${groupPauses}
          where ${groupPauses.groupId} = ${groups.id} and ${groupPauses.centerId} = ${groups.centerId}
            and ${groupPauses.fromMonth} <= ${month} and ${month} <= ${groupPauses.toMonth}
        )`,
      ),
    )
    .orderBy(asc(groups.startTime), asc(groups.id));
  const occupancy = await groupOccupancy(
    db,
    scope,
    rows.map((r) => r.groupId),
  );
  return rows.map((r) => ({
    groupId: r.groupId,
    level: detail ? { name: r.levelName, nameEn: r.levelNameEn } : null,
    subject: detail ? { name: r.subjectName, nameEn: r.subjectNameEn } : null,
    teacher: detail ? { name: r.teacherName, nameEn: r.teacherNameEn } : null,
    room: { name: r.roomName, capacity: r.roomCapacity },
    startTime: hhmm(r.startTime),
    endTime: hhmm(r.endTime),
    enrolled: occupancy.get(r.groupId)?.enrolled ?? 0,
  }));
}
