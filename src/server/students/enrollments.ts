import { and, asc, count, desc, eq, inArray, isNull, type SQL } from "drizzle-orm";
import { z } from "zod";
import { enrollments, groups, levels, parents, rooms, students, subjects, teachers } from "@/db/schema";
import type { Db, Executor } from "@/db/types";
import { cairoDate } from "@/lib/cairo-today";
import { NotFoundError, ValidationError } from "@/lib/errors";
import { parseMoneyToPiasters } from "@/lib/money";
import { periodOf } from "@/lib/payments/period";
import { requirePermission } from "@/lib/permissions";
import { recordActivity } from "../activity";
import type { Actor } from "../actor";
import { translateDbError } from "../db-errors";
import { lockStudent } from "../payments/ledger";
import { ensureMonthlyCharges, forgiveEnded } from "../payments/monthly";
import { chargeRequirementsOnJoin, holdRequirementsOf } from "../payments/requirements";
import { hhmm } from "../setup/groups";
import { assertInScope, centerFilter, isUuid, type CenterScope } from "../scope";
import { parseInput } from "../validate";
import { notHiddenStudent, visibleStudent } from "./visible";

// Enrolment (spec §6): a student in a group of the same branch, from a start date, with an
// optional monthly fee override. Ending sets the end date; rows are never deleted, so the
// history stays. Rosters and room occupancy count only OPEN enrolments (no end date) of
// visible, active students, so a future enrolment ended on its own start date never shows.

type Named = { name: string; nameEn: string | null };

/** What `groupDisplayName` (src/lib/group-name.ts) needs; the client builds the name in its language. */
export type GroupNameParts = {
  level: Named;
  subject: Named;
  teacher: Named;
  startTime: string;
  weekdays: number[];
};

export type EnrollmentRow = {
  id: string;
  groupId: string;
  group: GroupNameParts;
  /** `YYYY-MM-DD` */
  startDate: string;
  endDate: string | null;
  /** Piasters; null means the group's fee. */
  monthlyFeeOverride: number | null;
  /** The group's monthly fee, in piasters. */
  groupFee: number;
};

/** One student in a group's roster («الطلاب» tab). */
export type RosterRow = {
  enrollmentId: string;
  studentId: string;
  code: string;
  fullName: string;
  parentPhone: string;
  /** `YYYY-MM-DD` */
  startDate: string;
  /** Piasters; null means the group's fee. */
  monthlyFeeOverride: number | null;
};

export type Occupancy = { enrolled: number; capacity: number };

// ---- Group names ----

/** The columns `toGroupParts` reads; needs `groups`, `levels`, `subjects` and `teachers` joined. */
export const groupParts = {
  levelName: levels.name,
  levelNameEn: levels.nameEn,
  subjectName: subjects.name,
  subjectNameEn: subjects.nameEn,
  teacherName: teachers.name,
  teacherNameEn: teachers.nameEn,
  startTime: groups.startTime,
  weekdays: groups.weekdays,
};

export function toGroupParts(r: {
  levelName: string;
  levelNameEn: string | null;
  subjectName: string;
  subjectNameEn: string | null;
  teacherName: string;
  teacherNameEn: string | null;
  startTime: string;
  weekdays: number[];
}): GroupNameParts {
  return {
    level: { name: r.levelName, nameEn: r.levelNameEn },
    subject: { name: r.subjectName, nameEn: r.subjectNameEn },
    teacher: { name: r.teacherName, nameEn: r.teacherNameEn },
    startTime: hhmm(r.startTime),
    weekdays: r.weekdays,
  };
}

/** Enrolments with their groups' names, filtered by `where`. No permission check: callers check. */
export function enrollmentQuery(db: Db, where: SQL) {
  return db
    .select({
      id: enrollments.id,
      studentId: enrollments.studentId,
      groupId: enrollments.groupId,
      startDate: enrollments.startDate,
      endDate: enrollments.endDate,
      monthlyFeeOverride: enrollments.monthlyFeeOverride,
      groupFee: groups.monthlyFee,
      ...groupParts,
    })
    .from(enrollments)
    .innerJoin(groups, and(eq(groups.id, enrollments.groupId), eq(groups.centerId, enrollments.centerId)))
    .innerJoin(levels, and(eq(levels.id, groups.levelId), eq(levels.centerId, groups.centerId)))
    .innerJoin(subjects, and(eq(subjects.id, groups.subjectId), eq(subjects.centerId, groups.centerId)))
    .innerJoin(teachers, and(eq(teachers.id, groups.teacherId), eq(teachers.centerId, groups.centerId)))
    .where(where);
}

/**
 * Every enrolment of one student, open and ended, newest start first, for the profile.
 * No permission check: the caller (`getStudent`) has already loaded the student in scope.
 */
export async function studentEnrollments(
  db: Db,
  student: { id: string; centerId: string },
): Promise<EnrollmentRow[]> {
  const rows = await enrollmentQuery(
    db,
    and(eq(enrollments.studentId, student.id), eq(enrollments.centerId, student.centerId))!,
  ).orderBy(desc(enrollments.startDate), desc(enrollments.createdAt));
  return rows.map((e) => ({
    id: e.id,
    groupId: e.groupId,
    group: toGroupParts(e),
    startDate: e.startDate,
    endDate: e.endDate,
    monthlyFeeOverride: e.monthlyFeeOverride,
    groupFee: e.groupFee,
  }));
}

// ---- Input ----

/** A real calendar date as `YYYY-MM-DD` (years 2000–2099). */
export function isIsoDate(v: string): boolean {
  const m = /^(20\d{2})-(\d{2})-(\d{2})$/.exec(v);
  if (!m) return false;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  return d.getUTCFullYear() === Number(m[1]) && d.getUTCMonth() === Number(m[2]) - 1 && d.getUTCDate() === Number(m[3]);
}

/** An optional date: empty or absent means "today" (null here). */
const optionalDate = z.preprocess(
  (v) => (v === "" ? null : v),
  z.string("invalidDate").refine(isIsoDate, "invalidDate").optional().nullable(),
);

/** Piasters, a whole number ≥ 0, or null for the group's fee. */
const fee = z.number("invalidAmount").int("invalidAmount").min(0, "invalidAmount").max(999_999_999, "invalidAmount");

const enrollSchema = z.object({
  groupId: z.unknown(),
  startDate: optionalDate,
  monthlyFeeOverride: fee
    .optional()
    .nullable()
    .transform((v) => v ?? null),
});

const endSchema = z.object({ endDate: optionalDate });

// `monthlyFeeOverride` must be given: an absent value is refused, never read as "clear".
const feeSchema = z.object({ monthlyFeeOverride: fee.nullable() });

/**
 * The fee override field of a form, typed in pounds like the group form's fee: empty (or
 * absent) is null, the group's fee; anything that isn't money becomes NaN, which the
 * services refuse as `invalidAmount`.
 */
export function feeOverrideFromPounds(raw: string | null | undefined): number | null {
  const v = raw?.trim();
  if (!v) return null;
  return parseMoneyToPiasters(v) ?? Number.NaN;
}

const ENROLLMENT_DB_ERRORS = {
  // The open-enrolment check makes this unreachable; it is the backstop for two desks at once.
  enrollments_one_open: { code: "alreadyEnrolled" },
  enrollments_dates_check: { code: "endBeforeStart", field: "endDate" },
  enrollments_fee_override_check: { code: "invalidAmount", field: "monthlyFeeOverride" },
} as const;

// ---- Loads ----

/** An enrolment of the scope whose student isn't hidden by a clean-up, locked `FOR UPDATE`. */
async function lockEnrollment(ex: Executor, scope: CenterScope, id: string) {
  if (!isUuid(id)) throw new NotFoundError();
  const [row] = await ex
    .select({ enrollment: enrollments, code: students.code })
    .from(enrollments)
    .innerJoin(students, and(eq(students.id, enrollments.studentId), eq(students.centerId, enrollments.centerId)))
    .where(and(eq(enrollments.id, id), centerFilter(enrollments.centerId, scope), notHiddenStudent()))
    .for("update", { of: enrollments });
  if (!row) throw new NotFoundError();
  assertInScope(scope, row.enrollment.centerId);
  return { ...row.enrollment, studentCode: row.code };
}

/** The group's branch, through the scope; missing, malformed or out of scope is not found. */
export async function groupCenter(ex: Executor, scope: CenterScope, groupId: string): Promise<string> {
  if (!isUuid(groupId)) throw new NotFoundError();
  const [g] = await ex
    .select({ centerId: groups.centerId })
    .from(groups)
    .where(and(eq(groups.id, groupId), centerFilter(groups.centerId, scope)));
  if (!g) throw new NotFoundError();
  assertInScope(scope, g.centerId);
  return g.centerId;
}

// ---- Writes ----

/**
 * Enrols a student in a group of the student's branch (`students.edit`). The student must be
 * active and not deleted (`studentNotActive`; a hidden one is not found) and is locked, so a
 * concurrent deactivation can't leave an open enrolment behind. The group must be the
 * student's branch's (else not found) and active (`groupInactive`). The start date defaults
 * to today (Cairo); a second open enrolment in the same group is `alreadyEnrolled`.
 * Records `enrollment.create` on the student. If the enrolment is eligible for the current
 * Cairo month, that month's fee is created at once and paid from the student's credit
 * (payments spec §5.4), under the student lock already held, unless the student changed group this
 * month and the first group covers it; so are the group's one-off
 * charges still due (§5.8).
 */
export async function enrollStudent(
  db: Db,
  actor: Actor,
  scope: CenterScope,
  studentId: string,
  input: unknown,
  now: Date = new Date(),
): Promise<{ id: string }> {
  requirePermission(actor, "students.edit");
  const d = parseInput(enrollSchema, input);
  if (!isUuid(studentId) || !isUuid(d.groupId)) throw new NotFoundError();
  const groupId = d.groupId;
  try {
    return await db.transaction(async (tx) => {
      await holdRequirementsOf(tx, scope, studentId);
      const [s] = await tx
        .select({ id: students.id, centerId: students.centerId, code: students.code, status: students.status, deletedAt: students.deletedAt })
        .from(students)
        .where(and(eq(students.id, studentId), centerFilter(students.centerId, scope), notHiddenStudent()))
        .for("update");
      if (!s) throw new NotFoundError();
      assertInScope(scope, s.centerId);
      if (s.status !== "active" || s.deletedAt !== null) throw new ValidationError("studentNotActive");

      const [g] = await tx
        .select({ id: groups.id, active: groups.active })
        .from(groups)
        .where(and(eq(groups.id, groupId), eq(groups.centerId, s.centerId)));
      if (!g) throw new NotFoundError();
      if (!g.active) throw new ValidationError("groupInactive");

      const [open] = await tx
        .select({ id: enrollments.id })
        .from(enrollments)
        .where(
          and(
            eq(enrollments.studentId, s.id),
            eq(enrollments.groupId, g.id),
            eq(enrollments.centerId, s.centerId),
            isNull(enrollments.endDate),
          ),
        );
      if (open) throw new ValidationError("alreadyEnrolled");

      const today = cairoDate(now);
      const startDate = d.startDate ?? today;
      const [row] = await tx
        .insert(enrollments)
        .values({
          centerId: s.centerId,
          studentId: s.id,
          groupId: g.id,
          startDate,
          monthlyFeeOverride: d.monthlyFeeOverride,
          createdBy: actor.userId,
        })
        .returning({ id: enrollments.id });
      await recordActivity(tx, {
        actor,
        centerId: s.centerId,
        action: "enrollment.create",
        entity: "student",
        entityId: s.id,
        details: { code: s.code, groupId: g.id, startDate, monthlyFeeOverride: d.monthlyFeeOverride },
      });
      await ensureMonthlyCharges(tx, { period: periodOf(today), centerId: s.centerId, studentId: s.id });
      await chargeRequirementsOnJoin(tx, s.centerId, s.id, today, { groupId: g.id });
      return row;
    });
  } catch (err) {
    return translateDbError(err, ENROLLMENT_DB_ERRORS);
  }
}

/**
 * Ends an open enrolment (`students.edit`) on `endDate`, by default today (Cairo); an
 * enrolment that starts later ends on its own start date, as deactivation does. An end
 * before the start is `endBeforeStart`. Already ended: nothing changes, nothing is recorded.
 * Records `enrollment.end` on the student. Fees it turns out not to owe are forgiven (payments
 * spec §5.4, `forgiveEnded`): all of one that never ran (ended on its start date), else those of
 * months that begin on or after the end; and this month's of the group the student moved to.
 * The student row is locked first, as every money write does, then the enrolment.
 */
export async function endEnrollment(
  db: Db,
  actor: Actor,
  scope: CenterScope,
  enrollmentId: string,
  input: unknown = {},
  now: Date = new Date(),
): Promise<void> {
  requirePermission(actor, "students.edit");
  const d = parseInput(endSchema, input);
  if (!isUuid(enrollmentId)) throw new NotFoundError();
  try {
    await db.transaction(async (tx) => {
      const [owner] = await tx
        .select({ studentId: enrollments.studentId, centerId: enrollments.centerId })
        .from(enrollments)
        .where(and(eq(enrollments.id, enrollmentId), centerFilter(enrollments.centerId, scope)));
      if (!owner) throw new NotFoundError();
      await lockStudent(tx, owner.centerId, owner.studentId);
      const e = await lockEnrollment(tx, scope, enrollmentId);
      if (e.endDate !== null) return;
      let endDate = d.endDate;
      if (endDate == null) {
        const today = cairoDate(now);
        endDate = today < e.startDate ? e.startDate : today;
      }
      if (endDate < e.startDate) {
        throw new ValidationError("endBeforeStart", { endDate: { code: "endBeforeStart" } });
      }
      await tx
        .update(enrollments)
        .set({ endDate })
        .where(and(eq(enrollments.id, e.id), eq(enrollments.centerId, e.centerId)));
      await recordActivity(tx, {
        actor,
        centerId: e.centerId,
        action: "enrollment.end",
        entity: "student",
        entityId: e.studentId,
        details: { code: e.studentCode, groupId: e.groupId, endDate },
      });
      await forgiveEnded(tx, e.centerId, e.studentId, [e.id], actor.userId);
    });
  } catch (err) {
    return translateDbError(err, ENROLLMENT_DB_ERRORS);
  }
}

/**
 * Sets an open enrolment's monthly fee override in piasters (`students.edit`); null clears
 * it, so the group's fee applies. An ended enrolment is `enrollmentEnded`. The same value
 * again changes nothing and records nothing. Records `enrollment.fee` on the student.
 */
export async function setEnrollmentFee(
  db: Db,
  actor: Actor,
  scope: CenterScope,
  enrollmentId: string,
  input: unknown,
): Promise<void> {
  requirePermission(actor, "students.edit");
  const d = parseInput(feeSchema, input);
  try {
    await db.transaction(async (tx) => {
      const e = await lockEnrollment(tx, scope, enrollmentId);
      if (e.endDate !== null) throw new ValidationError("enrollmentEnded");
      if (e.monthlyFeeOverride === d.monthlyFeeOverride) return;
      await tx
        .update(enrollments)
        .set({ monthlyFeeOverride: d.monthlyFeeOverride })
        .where(and(eq(enrollments.id, e.id), eq(enrollments.centerId, e.centerId)));
      await recordActivity(tx, {
        actor,
        centerId: e.centerId,
        action: "enrollment.fee",
        entity: "student",
        entityId: e.studentId,
        details: { code: e.studentCode, groupId: e.groupId, from: e.monthlyFeeOverride, to: d.monthlyFeeOverride },
      });
    });
  } catch (err) {
    return translateDbError(err, ENROLLMENT_DB_ERRORS);
  }
}

// ---- Reads ----

/** The enrolments rosters and occupancy count: open, of a visible (not deleted, not hidden), active student. */
function countedEnrollment(): SQL {
  return and(isNull(enrollments.endDate), visibleStudent(), eq(students.status, "active"))!;
}

/** A group's roster (`students.view`): its counted enrolments, by name then ID. */
export async function groupRoster(db: Db, actor: Actor, scope: CenterScope, groupId: string): Promise<RosterRow[]> {
  requirePermission(actor, "students.view");
  const centerId = await groupCenter(db, scope, groupId);
  return db
    .select({
      enrollmentId: enrollments.id,
      studentId: students.id,
      code: students.code,
      fullName: students.fullName,
      parentPhone: parents.phone,
      startDate: enrollments.startDate,
      monthlyFeeOverride: enrollments.monthlyFeeOverride,
    })
    .from(enrollments)
    .innerJoin(students, and(eq(students.id, enrollments.studentId), eq(students.centerId, enrollments.centerId)))
    .innerJoin(parents, and(eq(parents.id, students.parentId), eq(parents.centerId, students.centerId)))
    .where(and(eq(enrollments.groupId, groupId), eq(enrollments.centerId, centerId), countedEnrollment()))
    .orderBy(asc(students.fullName), asc(students.code));
}

/**
 * How full each group's room is: the roster's count against the room's capacity. Numbers
 * only, so no permission is needed. Groups outside the scope (or malformed ids) are absent.
 */
export async function groupOccupancy(db: Db, scope: CenterScope, groupIds: string[]): Promise<Map<string, Occupancy>> {
  const ids = [...new Set(groupIds.filter((id) => isUuid(id)))];
  const result = new Map<string, Occupancy>();
  if (ids.length === 0) return result;
  const [capacities, counts] = await Promise.all([
    db
      .select({ id: groups.id, capacity: rooms.capacity })
      .from(groups)
      .innerJoin(rooms, and(eq(rooms.id, groups.roomId), eq(rooms.centerId, groups.centerId)))
      .where(and(inArray(groups.id, ids), centerFilter(groups.centerId, scope))),
    db
      .select({ groupId: enrollments.groupId, enrolled: count() })
      .from(enrollments)
      .innerJoin(students, and(eq(students.id, enrollments.studentId), eq(students.centerId, enrollments.centerId)))
      .where(and(inArray(enrollments.groupId, ids), centerFilter(enrollments.centerId, scope), countedEnrollment()))
      .groupBy(enrollments.groupId),
  ]);
  const enrolled = new Map(counts.map((c) => [c.groupId, c.enrolled]));
  for (const g of capacities) result.set(g.id, { enrolled: enrolled.get(g.id) ?? 0, capacity: g.capacity });
  return result;
}
