import { and, eq, inArray } from "drizzle-orm";
import { centers, classSessions, groups } from "@/db/schema";
import type { Db } from "@/db/types";
import { cairoSecondsOfDay, timeToSeconds } from "@/lib/attendance/time";
import { addDays, cairoDate } from "@/lib/cairo-today";
import { canAny, requirePermission } from "@/lib/permissions";
import type { Actor } from "../actor";
import { centerFilter, type CenterScope } from "../scope";
import { todaySessions, type TodaySession } from "./today";

// «جدول اليوم»: one day's classes in time order, with who teaches, where, how full the room is
// and whether attendance was taken.

export type SlotState = "done" | "now" | "next";

export type ScheduleRow = TodaySession & {
  branchName: string;
  branchNameEn: string | null;
  /** Where the class stands against the clock; null on any day but today. */
  state: SlotState | null;
  /** That day's attendance session; null when not started, or the actor may not see attendance. */
  session: { id: string; closed: boolean } | null;
};

/** The Saturday-to-Friday week `date` falls in. */
export function weekOf(date: string): string[] {
  const weekday = new Date(`${date}T12:00:00Z`).getUTCDay();
  const saturday = addDays(date, -((weekday + 1) % 7));
  return Array.from({ length: 7 }, (_, i) => addDays(saturday, i));
}

export function slotState(s: { startTime: string; endTime: string }, now: Date): SlotState {
  const at = cairoSecondsOfDay(now);
  if (at >= timeToSeconds(s.endTime)) return "done";
  return at >= timeToSeconds(s.startTime) ? "now" : "next";
}

/** The classes of one Cairo day (`groups.view`), earliest first; stopped and paused groups are left out. */
export async function daySchedule(
  db: Db,
  actor: Actor,
  scope: CenterScope,
  date: string,
  now: Date = new Date(),
): Promise<ScheduleRow[]> {
  requirePermission(actor, "groups.view");
  // Noon UTC is that same day in Cairo, summer and winter.
  const rows = await todaySessions(db, actor, scope, new Date(`${date}T12:00:00Z`));
  if (rows.length === 0) return [];
  const ids = rows.map((r) => r.groupId);
  const [branches, sessions] = await Promise.all([
    db
      .select({ groupId: groups.id, name: centers.name, nameEn: centers.nameEn })
      .from(groups)
      .innerJoin(centers, eq(centers.id, groups.centerId))
      .where(and(inArray(groups.id, ids), centerFilter(groups.centerId, scope))),
    canAny(actor, ["attendance.view", "attendance.add"])
      ? db
          .select({ groupId: classSessions.groupId, id: classSessions.id, closedAt: classSessions.closedAt })
          .from(classSessions)
          .where(
            and(
              inArray(classSessions.groupId, ids),
              eq(classSessions.date, date),
              centerFilter(classSessions.centerId, scope),
            ),
          )
      : [],
  ]);
  const branchOf = new Map(branches.map((b) => [b.groupId, b]));
  const sessionOf = new Map(sessions.map((s) => [s.groupId, s]));
  const isToday = date === cairoDate(now);
  return rows.map((r) => {
    const s = sessionOf.get(r.groupId);
    return {
      ...r,
      branchName: branchOf.get(r.groupId)?.name ?? "",
      branchNameEn: branchOf.get(r.groupId)?.nameEn ?? null,
      state: isToday ? slotState(r, now) : null,
      session: s ? { id: s.id, closed: s.closedAt !== null } : null,
    };
  });
}
