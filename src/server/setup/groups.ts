import { and, asc, eq, ilike, or, type SQL } from "drizzle-orm";
import { z } from "zod";
import { centers, groupPauses, groups, levels, rooms, subjects, teachers } from "@/db/schema";
import type { Db, Executor } from "@/db/types";
import { NotFoundError, ValidationError, type ErrorPayload } from "@/lib/errors";
import { parseMoneyToPiasters } from "@/lib/money";
import { requirePermission } from "@/lib/permissions";
import {
  WEEK_ORDER,
  isMonth,
  monthRangesOverlap,
  parseTime,
  slotsOverlap,
  toMinutes,
  type Weekday,
} from "@/lib/schedule";
import { recordActivity } from "../activity";
import type { Actor } from "../actor";
import { translateDbError } from "../db-errors";
import { assertInScope, centerFilter, isUuid, requireWriteCenter, type CenterScope } from "../scope";
import { parseInput } from "../validate";

type Named = { name: string; nameEn: string | null };

export type GroupRow = {
  id: string;
  centerId: string;
  centerName: string;
  centerNameEn: string | null;
  level: Named & { id: string };
  subject: Named & { id: string };
  teacher: Named & { id: string; active: boolean };
  room: { id: string; name: string; capacity: number };
  weekdays: number[];
  startTime: string;
  endTime: string;
  monthlyFee: number;
  active: boolean;
  showOnWebsite: boolean;
};

export const REASON_MAX = 80;

/** Postgres `time` comes back as `HH:MM:SS`; the app uses `HH:MM`. */
export const hhmm = (t: string): string => t.slice(0, 5);

const GROUP_ERRORS = {
  groups_weekdays_check: { code: "pickWeekday", field: "weekdays" },
  groups_time_check: { code: "endBeforeStart", field: "endTime" },
  groups_monthly_fee_check: { code: "invalidAmount", field: "monthlyFee" },
  groups_level_fk: { code: "notInBranch", field: "levelId" },
  groups_subject_fk: { code: "notInBranch", field: "subjectId" },
  groups_teacher_fk: { code: "notInBranch", field: "teacherId" },
  groups_room_fk: { code: "notInBranch", field: "roomId" },
  // Any enrolment, open or ended, keeps its group: history is never erased.
  enrollments_group_fk: { code: "groupHasStudents" },
} as const;

const PAUSE_ERRORS = {
  group_pauses_order_check: { code: "pauseOrder", field: "toMonth" },
  group_pauses_month_format_check: { code: "invalid", field: "fromMonth" },
} as const;

const refId = z.string("notInBranch").refine(isUuid, "notInBranch");

const time = (code: "invalidTime") =>
  z.string(code).transform((v, ctx) => {
    const t = parseTime(v);
    if (!t) {
      ctx.addIssue({ code: "custom", message: code });
      return z.NEVER;
    }
    return t;
  });

const groupSchema = z
  .object({
    levelId: refId,
    subjectId: refId,
    teacherId: refId,
    roomId: refId,
    weekdays: z
      .array(z.number("pickWeekday").int("pickWeekday").min(0, "pickWeekday").max(6, "pickWeekday"), "pickWeekday")
      .min(1, "pickWeekday")
      .transform((d) => [...new Set(d)]),
    startTime: time("invalidTime"),
    endTime: time("invalidTime"),
    monthlyFee: z.string("invalidAmount").transform((v, ctx) => {
      const p = parseMoneyToPiasters(v);
      if (p === null) {
        ctx.addIssue({ code: "custom", message: "invalidAmount" });
        return z.NEVER;
      }
      return p;
    }),
    showOnWebsite: z.boolean("invalid").default(false),
  })
  .superRefine((d, ctx) => {
    if (toMinutes(d.endTime) <= toMinutes(d.startTime)) {
      ctx.addIssue({ code: "custom", message: "endBeforeStart", path: ["endTime"] });
    }
  });

type GroupInput = z.output<typeof groupSchema>;

const pauseSchema = z.object({
  fromMonth: z.string("invalid").refine(isMonth, "invalid"),
  toMonth: z.string("invalid").refine(isMonth, "invalid"),
  reason: z
    .string("invalid")
    .trim()
    .max(REASON_MAX, "tooLong")
    .optional()
    .nullable()
    .transform((v) => (v ? v : null)),
});

/** The group row for `id` through the scope, locked `FOR UPDATE`; missing, malformed or out of scope is not found. */
async function loadGroup(ex: Executor, scope: CenterScope, id: string) {
  if (!isUuid(id)) throw new NotFoundError();
  const [row] = await ex
    .select()
    .from(groups)
    .where(and(eq(groups.id, id), centerFilter(groups.centerId, scope)))
    .for("update");
  if (!row) throw new NotFoundError();
  assertInScope(scope, row.centerId);
  return row;
}

const notInBranch = (field: string) => new ValidationError("notInBranch", { [field]: { code: "notInBranch" } });

/**
 * Locks the room row (so two saves into one room run one after the other), and returns it;
 * a room outside `centerId` is `notInBranch` on `roomId`.
 */
async function lockRoom(ex: Executor, centerId: string, roomId: string) {
  const [room] = await ex
    .select({ id: rooms.id, name: rooms.name })
    .from(rooms)
    .where(and(eq(rooms.id, roomId), eq(rooms.centerId, centerId)))
    .for("update");
  if (!room) throw notInBranch("roomId");
  return room;
}

/** Level, subject and teacher must all belong to `centerId`; an inactive teacher only if it's `keepTeacherId`. */
async function assertReferences(ex: Executor, centerId: string, d: GroupInput, keepTeacherId?: string) {
  const [level] = await ex
    .select({ id: levels.id })
    .from(levels)
    .where(and(eq(levels.id, d.levelId), eq(levels.centerId, centerId)));
  if (!level) throw notInBranch("levelId");
  const [subject] = await ex
    .select({ id: subjects.id })
    .from(subjects)
    .where(and(eq(subjects.id, d.subjectId), eq(subjects.centerId, centerId)));
  if (!subject) throw notInBranch("subjectId");
  const [teacher] = await ex
    .select({ id: teachers.id, active: teachers.active })
    .from(teachers)
    .where(and(eq(teachers.id, d.teacherId), eq(teachers.centerId, centerId)));
  if (!teacher) throw notInBranch("teacherId");
  if (!teacher.active && teacher.id !== keepTeacherId) {
    throw new ValidationError("teacherInactive", { teacherId: { code: "teacherInactive" } });
  }
}

/**
 * Throws `roomBusy` on `roomId` for the first clash (days in Egyptian week order) with another
 * ACTIVE group in the room. Touching times don't clash. Call after `lockRoom`.
 */
async function assertRoomFree(
  ex: Executor,
  centerId: string,
  room: { id: string; name: string },
  slot: { weekdays: number[]; start: string; end: string },
  excludeId?: string,
) {
  const others = await ex
    .select({
      id: groups.id,
      weekdays: groups.weekdays,
      startTime: groups.startTime,
      endTime: groups.endTime,
      level: { name: levels.name, nameEn: levels.nameEn },
      subject: { name: subjects.name, nameEn: subjects.nameEn },
    })
    .from(groups)
    .innerJoin(levels, and(eq(levels.id, groups.levelId), eq(levels.centerId, groups.centerId)))
    .innerJoin(subjects, and(eq(subjects.id, groups.subjectId), eq(subjects.centerId, groups.centerId)))
    .where(and(eq(groups.roomId, room.id), eq(groups.centerId, centerId), eq(groups.active, true)))
    .orderBy(asc(groups.startTime), asc(groups.id));
  for (const day of WEEK_ORDER) {
    if (!slot.weekdays.includes(day)) continue;
    for (const o of others) {
      if (o.id === excludeId) continue;
      const other = { weekdays: o.weekdays, start: hhmm(o.startTime), end: hhmm(o.endTime) };
      if (!slotsOverlap({ ...slot, weekdays: [day] }, other)) continue;
      // The top-level payload carries the params too: the toast reads it, and a reactivation
      // has no field to show the inline error on. Names stay structured; the client localizes them.
      const payload: ErrorPayload = {
        code: "roomBusy",
        params: {
          room: room.name,
          day: { weekday: day as Weekday },
          from: { time: other.start },
          to: { time: other.end },
          group: { names: [o.subject, o.level] },
        },
      };
      throw new ValidationError(payload, { roomId: payload });
    }
  }
}

const rowSelect = {
  id: groups.id,
  centerId: groups.centerId,
  centerName: centers.name,
  centerNameEn: centers.nameEn,
  levelId: levels.id,
  levelName: levels.name,
  levelNameEn: levels.nameEn,
  subjectId: subjects.id,
  subjectName: subjects.name,
  subjectNameEn: subjects.nameEn,
  teacherId: teachers.id,
  teacherName: teachers.name,
  teacherNameEn: teachers.nameEn,
  teacherActive: teachers.active,
  roomId: rooms.id,
  roomName: rooms.name,
  roomCapacity: rooms.capacity,
  weekdays: groups.weekdays,
  startTime: groups.startTime,
  endTime: groups.endTime,
  monthlyFee: groups.monthlyFee,
  active: groups.active,
  showOnWebsite: groups.showOnWebsite,
};

function groupsQuery(db: Db) {
  return db
    .select(rowSelect)
    .from(groups)
    .innerJoin(centers, eq(centers.id, groups.centerId))
    .innerJoin(levels, and(eq(levels.id, groups.levelId), eq(levels.centerId, groups.centerId)))
    .innerJoin(subjects, and(eq(subjects.id, groups.subjectId), eq(subjects.centerId, groups.centerId)))
    .innerJoin(teachers, and(eq(teachers.id, groups.teacherId), eq(teachers.centerId, groups.centerId)))
    .innerJoin(rooms, and(eq(rooms.id, groups.roomId), eq(rooms.centerId, groups.centerId)));
}

function toRow(r: Awaited<ReturnType<typeof groupsQuery>>[number]): GroupRow {
  return {
    id: r.id,
    centerId: r.centerId,
    centerName: r.centerName,
    centerNameEn: r.centerNameEn,
    level: { id: r.levelId, name: r.levelName, nameEn: r.levelNameEn },
    subject: { id: r.subjectId, name: r.subjectName, nameEn: r.subjectNameEn },
    teacher: { id: r.teacherId, name: r.teacherName, nameEn: r.teacherNameEn, active: r.teacherActive },
    room: { id: r.roomId, name: r.roomName, capacity: r.roomCapacity },
    weekdays: r.weekdays,
    startTime: hhmm(r.startTime),
    endTime: hhmm(r.endTime),
    monthlyFee: r.monthlyFee,
    active: r.active,
    showOnWebsite: r.showOnWebsite,
  };
}

const escapeLike = (s: string) => s.replace(/[\\%_]/g, (c) => `\\${c}`);

export type GroupFilters = {
  teacherId?: string;
  levelId?: string;
  roomId?: string;
  q?: string;
  includeInactive?: boolean;
};

/** Groups in scope by subject name then start time; active only unless `includeInactive`. */
export async function listGroups(db: Db, actor: Actor, scope: CenterScope, f: GroupFilters = {}): Promise<GroupRow[]> {
  requirePermission(actor, "groups.view");
  const conds: (SQL | undefined)[] = [centerFilter(groups.centerId, scope)];
  if (!f.includeInactive) conds.push(eq(groups.active, true));
  if (isUuid(f.teacherId)) conds.push(eq(groups.teacherId, f.teacherId));
  if (isUuid(f.levelId)) conds.push(eq(groups.levelId, f.levelId));
  if (isUuid(f.roomId)) conds.push(eq(groups.roomId, f.roomId));
  const q = f.q?.trim();
  if (q) {
    const pattern = `%${escapeLike(q)}%`;
    conds.push(
      or(
        ilike(levels.name, pattern),
        ilike(levels.nameEn, pattern),
        ilike(subjects.name, pattern),
        ilike(subjects.nameEn, pattern),
        ilike(teachers.name, pattern),
        ilike(teachers.nameEn, pattern),
      ),
    );
  }
  const rows = await groupsQuery(db)
    .where(and(...conds))
    .orderBy(asc(subjects.name), asc(groups.startTime), asc(groups.id));
  return rows.map(toRow);
}

/** One group with its pauses (oldest month first); out of scope or missing is not found. */
export async function getGroup(
  db: Db,
  actor: Actor,
  scope: CenterScope,
  id: string,
): Promise<GroupRow & { pauses: { id: string; fromMonth: string; toMonth: string; reason: string | null }[] }> {
  requirePermission(actor, "groups.view");
  if (!isUuid(id)) throw new NotFoundError();
  const [row] = await groupsQuery(db).where(and(eq(groups.id, id), centerFilter(groups.centerId, scope)));
  if (!row) throw new NotFoundError();
  assertInScope(scope, row.centerId);
  const pauses = await db
    .select({ id: groupPauses.id, fromMonth: groupPauses.fromMonth, toMonth: groupPauses.toMonth, reason: groupPauses.reason })
    .from(groupPauses)
    .where(and(eq(groupPauses.groupId, row.id), eq(groupPauses.centerId, row.centerId)))
    .orderBy(asc(groupPauses.fromMonth));
  return { ...toRow(row), pauses };
}

/** The pickers for a group form in one center; teachers are the active ones plus `currentTeacherId`. */
export async function groupFormOptions(db: Db, actor: Actor, centerId: string, currentTeacherId?: string) {
  requirePermission(actor, "groups.view");
  if (!isUuid(centerId)) throw new NotFoundError();
  const [lv, sb, th, rm] = await Promise.all([
    db.select({ id: levels.id, name: levels.name, nameEn: levels.nameEn }).from(levels).where(eq(levels.centerId, centerId)).orderBy(asc(levels.name)),
    db.select({ id: subjects.id, name: subjects.name, nameEn: subjects.nameEn }).from(subjects).where(eq(subjects.centerId, centerId)).orderBy(asc(subjects.name)),
    db
      .select({ id: teachers.id, name: teachers.name, nameEn: teachers.nameEn, active: teachers.active })
      .from(teachers)
      .where(
        and(
          eq(teachers.centerId, centerId),
          isUuid(currentTeacherId) ? or(eq(teachers.active, true), eq(teachers.id, currentTeacherId)) : eq(teachers.active, true),
        ),
      )
      .orderBy(asc(teachers.name)),
    db.select({ id: rooms.id, name: rooms.name, capacity: rooms.capacity }).from(rooms).where(eq(rooms.centerId, centerId)).orderBy(asc(rooms.name)),
  ]);
  return { levels: lv, subjects: sb, teachers: th, rooms: rm };
}

const fields = (d: GroupInput) => ({
  levelId: d.levelId,
  subjectId: d.subjectId,
  teacherId: d.teacherId,
  roomId: d.roomId,
  weekdays: d.weekdays,
  startTime: d.startTime,
  endTime: d.endTime,
  monthlyFee: d.monthlyFee,
  showOnWebsite: d.showOnWebsite,
});

export async function createGroup(db: Db, actor: Actor, scope: CenterScope, input: unknown): Promise<{ id: string }> {
  requirePermission(actor, "groups.add");
  const d = parseInput(groupSchema, input);
  const centerId = requireWriteCenter(scope);
  try {
    return await db.transaction(async (tx) => {
      const room = await lockRoom(tx, centerId, d.roomId);
      await assertReferences(tx, centerId, d);
      await assertRoomFree(tx, centerId, room, { weekdays: d.weekdays, start: d.startTime, end: d.endTime });
      const [row] = await tx.insert(groups).values({ ...fields(d), centerId }).returning({ id: groups.id });
      await recordActivity(tx, {
        actor,
        centerId,
        action: "group.create",
        entity: "group",
        entityId: row.id,
        details: { room: room.name, weekdays: d.weekdays, startTime: d.startTime, endTime: d.endTime },
      });
      return row;
    });
  } catch (err) {
    return translateDbError(err, GROUP_ERRORS);
  }
}

export async function updateGroup(db: Db, actor: Actor, scope: CenterScope, id: string, input: unknown): Promise<void> {
  requirePermission(actor, "groups.edit");
  const d = parseInput(groupSchema, input);
  try {
    await db.transaction(async (tx) => {
      const g = await loadGroup(tx, scope, id);
      const room = await lockRoom(tx, g.centerId, d.roomId);
      await assertReferences(tx, g.centerId, d, g.teacherId);
      if (g.active) {
        await assertRoomFree(tx, g.centerId, room, { weekdays: d.weekdays, start: d.startTime, end: d.endTime }, g.id);
      }
      await tx.update(groups).set(fields(d)).where(and(eq(groups.id, g.id), eq(groups.centerId, g.centerId)));
      await recordActivity(tx, {
        actor,
        centerId: g.centerId,
        action: "group.update",
        entity: "group",
        entityId: g.id,
        details: { room: room.name, weekdays: d.weekdays, startTime: d.startTime, endTime: d.endTime },
      });
    });
  } catch (err) {
    return translateDbError(err, GROUP_ERRORS);
  }
}

/**
 * Deletes a group with no enrolments, open or ended (`groupHasStudents` otherwise: the
 * enrolment history keeps it, so deactivate it instead). Its pauses go with it.
 */
export async function deleteGroup(db: Db, actor: Actor, scope: CenterScope, id: string): Promise<void> {
  requirePermission(actor, "groups.delete");
  try {
    await db.transaction(async (tx) => {
      const g = await loadGroup(tx, scope, id);
      await tx.delete(groups).where(and(eq(groups.id, g.id), eq(groups.centerId, g.centerId)));
      await recordActivity(tx, {
        actor,
        centerId: g.centerId,
        action: "group.delete",
        entity: "group",
        entityId: g.id,
        details: { weekdays: g.weekdays, startTime: hhmm(g.startTime), endTime: hhmm(g.endTime) },
      });
    });
  } catch (err) {
    return translateDbError(err, GROUP_ERRORS);
  }
}

/** Deactivating frees the room; activating re-runs the locked room check. */
export async function setGroupActive(db: Db, actor: Actor, scope: CenterScope, id: string, active: boolean): Promise<void> {
  requirePermission(actor, "groups.edit");
  await db.transaction(async (tx) => {
    const g = await loadGroup(tx, scope, id);
    if (active) {
      const room = await lockRoom(tx, g.centerId, g.roomId);
      await assertRoomFree(
        tx,
        g.centerId,
        room,
        { weekdays: g.weekdays, start: hhmm(g.startTime), end: hhmm(g.endTime) },
        g.id,
      );
    }
    await tx.update(groups).set({ active }).where(and(eq(groups.id, g.id), eq(groups.centerId, g.centerId)));
    await recordActivity(tx, {
      actor,
      centerId: g.centerId,
      action: active ? "group.activate" : "group.deactivate",
      entity: "group",
      entityId: g.id,
    });
  });
}

export async function addGroupPause(db: Db, actor: Actor, scope: CenterScope, groupId: string, input: unknown): Promise<{ id: string }> {
  requirePermission(actor, "groups.edit");
  const d = parseInput(pauseSchema, input, { maxLengths: { reason: REASON_MAX } });
  if (d.fromMonth > d.toMonth) {
    throw new ValidationError("pauseOrder", { toMonth: { code: "pauseOrder" } });
  }
  try {
    return await db.transaction(async (tx) => {
      const g = await loadGroup(tx, scope, groupId);
      const existing = await tx
        .select({ fromMonth: groupPauses.fromMonth, toMonth: groupPauses.toMonth })
        .from(groupPauses)
        .where(and(eq(groupPauses.groupId, g.id), eq(groupPauses.centerId, g.centerId)));
      if (existing.some((p) => monthRangesOverlap(p, d))) {
        throw new ValidationError("pauseOverlap", { fromMonth: { code: "pauseOverlap" } });
      }
      const [row] = await tx
        .insert(groupPauses)
        .values({ groupId: g.id, centerId: g.centerId, fromMonth: d.fromMonth, toMonth: d.toMonth, reason: d.reason })
        .returning({ id: groupPauses.id });
      await recordActivity(tx, {
        actor,
        centerId: g.centerId,
        action: "group.pause.create",
        entity: "group",
        entityId: g.id,
        details: { fromMonth: d.fromMonth, toMonth: d.toMonth },
      });
      return row;
    });
  } catch (err) {
    return translateDbError(err, PAUSE_ERRORS);
  }
}

/** A pause is loaded through the scope on its own `center_id` (the same as its group's). */
export async function deleteGroupPause(db: Db, actor: Actor, scope: CenterScope, pauseId: string): Promise<void> {
  requirePermission(actor, "groups.edit");
  if (!isUuid(pauseId)) throw new NotFoundError();
  await db.transaction(async (tx) => {
    const [p] = await tx
      .select()
      .from(groupPauses)
      .where(and(eq(groupPauses.id, pauseId), centerFilter(groupPauses.centerId, scope)))
      .for("update");
    if (!p) throw new NotFoundError();
    assertInScope(scope, p.centerId);
    await tx.delete(groupPauses).where(and(eq(groupPauses.id, p.id), eq(groupPauses.centerId, p.centerId)));
    await recordActivity(tx, {
      actor,
      centerId: p.centerId,
      action: "group.pause.delete",
      entity: "group",
      entityId: p.groupId,
      details: { fromMonth: p.fromMonth, toMonth: p.toMonth },
    });
  });
}

