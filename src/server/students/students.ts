import { and, asc, desc, eq, inArray, isNotNull, isNull, or, sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import {
  centers,
  enrollments,
  groups,
  levels,
  parents,
  studentCards,
  students,
  subjects,
  teachers,
  user,
} from "@/db/schema";
import type { Db, Executor } from "@/db/types";
import { cairoDate } from "@/lib/cairo-today";
import { NotFoundError, ValidationError, type ErrorPayload } from "@/lib/errors";
import { parseMoneyToPiasters } from "@/lib/money";
import { requirePermission } from "@/lib/permissions";
import { formatStudentCode, parseScannedCode } from "@/lib/student-code";
import { recordActivity } from "../activity";
import type { Actor } from "../actor";
import { translateDbError } from "../db-errors";
import { hhmm } from "../setup/groups";
import { assertInScope, centerFilter, isUuid, requireWriteCenter, type CenterScope } from "../scope";
import { parseInput } from "../validate";
import { readScannedCode } from "./cards";
import { liftDeletedParentBan, syncStudentLoginBan } from "./login-bans";
import { nameMatches, phoneMatches } from "./name-search";
import {
  LIST_LIMIT,
  PARENT_DB_ERRORS,
  optionalPhone,
  parseParentChoice,
  phoneOwner,
  resolveParentChoice,
  type LoginSummary,
  type ParentChoice,
} from "./parents";
import { notHiddenStudent, visibleStudent } from "./visible";

// Students (spec §6): registered by scanning a blank card, edited, deactivated, soft-deleted
// and restored. The student's ID is the code of the card they registered with, and never changes.

export const STUDENT_TEXT_MAX = { fullName: 80, school: 80, address: 160, notes: 500 } as const;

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

export type StudentCardRow = {
  code: string;
  status: "blank" | "active" | "retired";
  retiredReason: "lost" | "term" | null;
  assignedAt: Date | null;
  retiredAt: Date | null;
};

export type StudentDetail = {
  id: string;
  centerId: string;
  centerName: string;
  centerNameEn: string | null;
  code: string;
  fullName: string;
  levelId: string;
  levelName: string;
  levelNameEn: string | null;
  gender: "male" | "female" | null;
  phone: string | null;
  school: string | null;
  address: string | null;
  notes: string | null;
  status: "active" | "inactive";
  deleted: boolean;
  createdAt: Date;
  parent: {
    id: string;
    name: string;
    phone: string;
    phone2: string | null;
    /** The parent's other visible students. */
    siblings: { id: string; fullName: string; code: string }[];
  };
  /** Every card the student has held, oldest first. */
  cards: StudentCardRow[];
  /** Every enrolment, open and ended, newest start first. */
  enrollments: EnrollmentRow[];
  login: LoginSummary | null;
  parentLogin: LoginSummary | null;
};

export type StudentRow = {
  id: string;
  code: string;
  fullName: string;
  levelName: string;
  levelNameEn: string | null;
  status: "active" | "inactive";
  deleted: boolean;
  parentPhone: string;
  /** The groups of the open enrolments. */
  groups: GroupNameParts[];
  centerName: string;
  centerNameEn: string | null;
};

export type StudentFilter = {
  q?: string;
  levelId?: string;
  groupId?: string;
  /** No status: active and inactive, not deleted. `deleted`: only soft-deleted ones. */
  status?: "active" | "inactive" | "deleted";
};

// ---- Input ----

const optionalText = (max: number) =>
  z
    .string("invalid")
    .trim()
    .max(max, "tooLong")
    .optional()
    .nullable()
    .transform((v) => (v ? v : null));

/** The student's own fields, shared by registration and editing. `parent` is parsed on its own. */
const studentFields = {
  fullName: z.string("required").trim().min(1, "required").max(STUDENT_TEXT_MAX.fullName, "tooLong"),
  levelId: z.string("required").min(1, "required"),
  parent: z.unknown(),
  gender: z.preprocess(
    (v) => (v === "" ? null : v),
    z.enum(["male", "female"], "invalid").optional().nullable(),
  ),
  phone: optionalPhone,
  school: optionalText(STUDENT_TEXT_MAX.school),
  address: optionalText(STUDENT_TEXT_MAX.address),
  notes: optionalText(STUDENT_TEXT_MAX.notes),
};

/** Piasters, a whole number ≥ 0; null or absent means the group's fee. */
const feeOverride = z
  .number("invalidAmount")
  .int("invalidAmount")
  .min(0, "invalidAmount")
  .max(999_999_999, "invalidAmount")
  .optional()
  .nullable()
  .transform((v) => v ?? null);

const updateSchema = z.object(studentFields);
const registerSchema = z.object({
  ...studentFields,
  code: z.string("required").min(1, "required"),
  groups: z
    .array(z.object({ groupId: z.string("invalid"), monthlyFeeOverride: feeOverride }), "invalid")
    .optional()
    .transform((gs) => {
      // One enrolment per group: a repeated group keeps its last fee.
      const byId = new Map<string, number | null>();
      for (const g of gs ?? []) byId.set(g.groupId, g.monthlyFeeOverride);
      return [...byId].map(([groupId, monthlyFeeOverride]) => ({ groupId, monthlyFeeOverride }));
    }),
});

/** Parses the student fields and the parent choice together, so the form gets every field's error at once. */
function parseStudentForm<T>(schema: z.ZodType<T>, input: unknown): { data: T; parent: ParentChoice } {
  const errors: Record<string, ErrorPayload> = {};
  let data: T | undefined;
  let parent: ParentChoice | undefined;
  try {
    data = parseInput(schema, input, { maxLengths: STUDENT_TEXT_MAX });
  } catch (err) {
    if (!(err instanceof ValidationError)) throw err;
    Object.assign(errors, err.fieldErrors);
  }
  try {
    parent = parseParentChoice(typeof input === "object" && input !== null ? (input as { parent?: unknown }).parent : undefined);
  } catch (err) {
    if (!(err instanceof ValidationError)) throw err;
    Object.assign(errors, err.fieldErrors);
  }
  if (data === undefined || parent === undefined) throw new ValidationError("invalid", errors);
  return { data, parent };
}

/** A text field of a form, or undefined when it is missing or not text. */
function formText(form: FormData, name: string): string | undefined {
  const v = form.get(name);
  return typeof v === "string" ? v : undefined;
}

/**
 * The student form's fields as `updateStudent` takes them. Field names: `fullName`, `levelId`,
 * `gender` (`male` | `female` | empty), `phone`, `school`, `address`, `notes`, and the parent as
 * `parentMode` (`link` | `new`) with `parentId` (link) or `parentName`, `parentPhone`,
 * `parentPhone2` (new). Field errors come back under these same names.
 */
export function studentInputFromForm(form: FormData) {
  const mode = formText(form, "parentMode");
  const parent =
    mode === "link"
      ? { mode, parentId: formText(form, "parentId") }
      : mode === "new"
        ? {
            mode,
            name: formText(form, "parentName"),
            phone: formText(form, "parentPhone"),
            phone2: formText(form, "parentPhone2"),
          }
        : { mode };
  return {
    fullName: formText(form, "fullName"),
    levelId: formText(form, "levelId"),
    parent,
    gender: formText(form, "gender"),
    phone: formText(form, "phone"),
    school: formText(form, "school"),
    address: formText(form, "address"),
    notes: formText(form, "notes"),
  };
}

/**
 * The «طالب جديد» form as `registerStudent` takes it: `studentInputFromForm`'s fields plus
 * `code` and the groups as repeated `groupId` values, each with an optional fee override in
 * pounds under `fee:<groupId>` (empty: the group's fee). A fee that isn't money becomes NaN,
 * which the service refuses as `invalidAmount` on `groups`.
 */
export function registerInputFromForm(form: FormData) {
  const groupIds = form.getAll("groupId").filter((v): v is string => typeof v === "string");
  return {
    code: formText(form, "code"),
    ...studentInputFromForm(form),
    groups: groupIds.map((groupId) => {
      const fee = formText(form, `fee:${groupId}`)?.trim();
      return { groupId, monthlyFeeOverride: fee ? (parseMoneyToPiasters(fee) ?? Number.NaN) : null };
    }),
  };
}

// ---- Shared checks ----

const cardError = (code: "invalid" | "cardInUse" | "cardRetired" | "cardNotIssued" | "cardOtherBranch") =>
  new ValidationError(code, { code: { code } });

const STUDENT_DB_ERRORS = {
  ...PARENT_DB_ERRORS("parentPhone"),
  // The card pre-check makes these unreachable; they are the backstop for two desks at once.
  students_code_unique: { code: "cardInUse", field: "code" },
  student_cards_one_active: { code: "cardInUse", field: "code" },
} as const;

/** The level must be one of `centerId`'s; anything else is not found. */
async function assertLevel(ex: Executor, centerId: string, levelId: string): Promise<void> {
  if (!isUuid(levelId)) throw new NotFoundError();
  const [level] = await ex
    .select({ id: levels.id })
    .from(levels)
    .where(and(eq(levels.id, levelId), eq(levels.centerId, centerId)));
  if (!level) throw new NotFoundError();
}

/** Every group must be an active group of `centerId`; anything else is not found. */
async function assertGroups(ex: Executor, centerId: string, groupIds: string[]): Promise<void> {
  if (groupIds.length === 0) return;
  if (!groupIds.every(isUuid)) throw new NotFoundError();
  const found = await ex
    .select({ id: groups.id })
    .from(groups)
    .where(and(inArray(groups.id, groupIds), eq(groups.centerId, centerId), eq(groups.active, true)));
  if (found.length !== groupIds.length) throw new NotFoundError();
}

/** A student of the scope not hidden by a clean-up (deleted or not), locked `FOR UPDATE`. */
async function lockStudent(ex: Executor, scope: CenterScope, id: string) {
  if (!isUuid(id)) throw new NotFoundError();
  const [row] = await ex
    .select()
    .from(students)
    .where(and(eq(students.id, id), centerFilter(students.centerId, scope), notHiddenStudent()))
    .for("update");
  if (!row) throw new NotFoundError();
  assertInScope(scope, row.centerId);
  return row;
}

/**
 * Ends the student's open enrolments today (Cairo); one that starts later ends on its own
 * start date, never before it. Ended enrolments are never touched.
 */
async function endOpenEnrollments(ex: Executor, s: { id: string; centerId: string }): Promise<void> {
  const today = cairoDate(new Date());
  await ex
    .update(enrollments)
    .set({ endDate: sql`greatest(${enrollments.startDate}, ${today}::date)` })
    .where(and(eq(enrollments.studentId, s.id), eq(enrollments.centerId, s.centerId), isNull(enrollments.endDate)));
}

// ---- Writes ----

/**
 * Registers a student from a blank card of the scope's one branch, in one transaction: the
 * card row is locked `FOR UPDATE` (two desks scanning one card queue up, and the second gets
 * `cardInUse`); the level, the groups (active, same branch) and a linked parent must be the
 * branch's (else not found); a new parent is created; the card goes active; each group gets
 * an enrolment starting today (Cairo). Records `student.register`, and `parent.create` for a
 * new parent.
 */
export async function registerStudent(
  db: Db,
  actor: Actor,
  scope: CenterScope,
  input: unknown,
): Promise<{ id: string; code: string }> {
  requirePermission(actor, "students.add");
  const centerId = requireWriteCenter(scope);
  const { data, parent } = parseStudentForm(registerSchema, input);
  try {
    return await db.transaction(async (tx) => {
      const scanned = await readScannedCode(tx, centerId, data.code);
      if (scanned.kind === "invalid") throw cardError("invalid");
      // Told by the letter alone: nothing about another branch's cards is read.
      if (scanned.kind === "otherBranch") throw cardError("cardOtherBranch");
      const [card] = await tx
        .select({ id: studentCards.id, status: studentCards.status })
        .from(studentCards)
        .where(and(eq(studentCards.centerId, centerId), eq(studentCards.number, scanned.number)))
        .for("update");
      if (!card) throw cardError("cardNotIssued");
      if (card.status === "active") throw cardError("cardInUse");
      if (card.status === "retired") throw cardError("cardRetired");

      await assertLevel(tx, centerId, data.levelId);
      await assertGroups(tx, centerId, data.groups.map((g) => g.groupId));
      const parentId = await resolveParentChoice(tx, actor, centerId, parent);

      const [student] = await tx
        .insert(students)
        .values({
          centerId,
          code: scanned.code,
          fullName: data.fullName,
          levelId: data.levelId,
          parentId,
          gender: data.gender ?? null,
          phone: data.phone,
          school: data.school,
          address: data.address,
          notes: data.notes,
          createdBy: actor.userId,
        })
        .returning({ id: students.id, code: students.code });

      const [activated] = await tx
        .update(studentCards)
        .set({ status: "active", studentId: student.id, assignedAt: sql`now()` })
        .where(and(eq(studentCards.id, card.id), eq(studentCards.status, "blank")))
        .returning({ id: studentCards.id });
      if (!activated) throw cardError("cardInUse");

      if (data.groups.length > 0) {
        const startDate = cairoDate(new Date());
        await tx.insert(enrollments).values(
          data.groups.map((g) => ({
            centerId,
            studentId: student.id,
            groupId: g.groupId,
            startDate,
            monthlyFeeOverride: g.monthlyFeeOverride,
            createdBy: actor.userId,
          })),
        );
      }

      await recordActivity(tx, {
        actor,
        centerId,
        action: "student.register",
        entity: "student",
        entityId: student.id,
        details: { code: student.code, name: data.fullName, groups: data.groups.length },
      });
      return student;
    });
  } catch (err) {
    return translateDbError(err, STUDENT_DB_ERRORS);
  }
}

/**
 * Edits a student's details and parent link (`{ mode }`, as in registration). The ID is never
 * editable: a `code` in the input is ignored. A new parent is created under `students.edit`.
 */
export async function updateStudent(
  db: Db,
  actor: Actor,
  scope: CenterScope,
  id: string,
  input: unknown,
): Promise<void> {
  requirePermission(actor, "students.edit");
  const { data, parent } = parseStudentForm(updateSchema, input);
  try {
    await db.transaction(async (tx) => {
      const s = await lockStudent(tx, scope, id);
      await assertLevel(tx, s.centerId, data.levelId);
      const parentId = await resolveParentChoice(tx, actor, s.centerId, parent, s.parentId);
      await tx
        .update(students)
        .set({
          fullName: data.fullName,
          levelId: data.levelId,
          parentId,
          gender: data.gender ?? null,
          phone: data.phone,
          school: data.school,
          address: data.address,
          notes: data.notes,
        })
        .where(and(eq(students.id, s.id), eq(students.centerId, s.centerId)));
      await recordActivity(tx, {
        actor,
        centerId: s.centerId,
        action: "student.update",
        entity: "student",
        entityId: s.id,
        details: { code: s.code, name: data.fullName },
      });
    });
  } catch (err) {
    return translateDbError(err, STUDENT_DB_ERRORS);
  }
}

/**
 * Deactivating ends the open enrolments today and bans the login (`student-inactive`);
 * reactivating lifts only that ban. Enrolments stay ended.
 */
export async function setStudentActive(
  db: Db,
  actor: Actor,
  scope: CenterScope,
  id: string,
  active: boolean,
): Promise<void> {
  requirePermission(actor, "students.edit");
  await db.transaction(async (tx) => {
    const s = await lockStudent(tx, scope, id);
    const status = active ? "active" : "inactive";
    await tx
      .update(students)
      .set({ status })
      .where(and(eq(students.id, s.id), eq(students.centerId, s.centerId)));
    if (!active) await endOpenEnrollments(tx, s);
    await syncStudentLoginBan(tx, { userId: s.userId, status, deleted: s.deletedAt !== null });
    await recordActivity(tx, {
      actor,
      centerId: s.centerId,
      action: active ? "student.activate" : "student.deactivate",
      entity: "student",
      entityId: s.id,
      details: { code: s.code },
    });
  });
}

/**
 * Soft-deletes a student: hidden from lists and search (a "deleted" filter shows them), open
 * enrolments ended today, login banned (`student-deleted`). The card stays active.
 */
export async function deleteStudent(db: Db, actor: Actor, scope: CenterScope, id: string): Promise<void> {
  requirePermission(actor, "students.delete");
  await db.transaction(async (tx) => {
    const s = await lockStudent(tx, scope, id);
    if (s.deletedAt === null) {
      await tx
        .update(students)
        .set({ deletedAt: sql`now()` })
        .where(and(eq(students.id, s.id), eq(students.centerId, s.centerId)));
    }
    await endOpenEnrollments(tx, s);
    await syncStudentLoginBan(tx, { userId: s.userId, status: s.status, deleted: true });
    await recordActivity(tx, {
      actor,
      centerId: s.centerId,
      action: "student.delete",
      entity: "student",
      entityId: s.id,
      details: { code: s.code },
    });
  });
}

/**
 * Brings a deleted student back; the ended enrolments stay ended. Lifts only the
 * `student-deleted` ban (an inactive student's login stays banned as `student-inactive`).
 * A parent deleted meanwhile comes back too, unless another family now has its phone
 * (`parentPhoneTaken` with that family's id).
 */
export async function restoreStudent(db: Db, actor: Actor, scope: CenterScope, id: string): Promise<void> {
  requirePermission(actor, "students.delete");
  try {
    await db.transaction(async (tx) => {
      const s = await lockStudent(tx, scope, id);
      const [parent] = await tx
        .select({ id: parents.id, phone: parents.phone, deletedAt: parents.deletedAt, userId: parents.userId })
        .from(parents)
        .where(and(eq(parents.id, s.parentId), eq(parents.centerId, s.centerId)))
        .for("update");
      if (parent && parent.deletedAt !== null) {
        const owner = await phoneOwner(tx, s.centerId, parent.phone);
        if (owner) {
          const payload: ErrorPayload = { code: "parentPhoneTaken", params: { parentId: owner } };
          throw new ValidationError(payload);
        }
        await tx
          .update(parents)
          .set({ deletedAt: null })
          .where(and(eq(parents.id, parent.id), eq(parents.centerId, s.centerId)));
        await liftDeletedParentBan(tx, parent.userId);
      }
      await tx
        .update(students)
        .set({ deletedAt: null })
        .where(and(eq(students.id, s.id), eq(students.centerId, s.centerId)));
      await syncStudentLoginBan(tx, { userId: s.userId, status: s.status, deleted: false });
      await recordActivity(tx, {
        actor,
        centerId: s.centerId,
        action: "student.restore",
        entity: "student",
        entityId: s.id,
        details: { code: s.code, ...(parent?.deletedAt ? { parentRestored: true } : {}) },
      });
    });
  } catch (err) {
    return translateDbError(err, PARENT_DB_ERRORS("parentPhone"));
  }
}

// ---- Reads ----

const groupParts = {
  levelName: levels.name,
  levelNameEn: levels.nameEn,
  subjectName: subjects.name,
  subjectNameEn: subjects.nameEn,
  teacherName: teachers.name,
  teacherNameEn: teachers.nameEn,
  startTime: groups.startTime,
  weekdays: groups.weekdays,
};

function toGroupParts(r: {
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

/** Enrolments with their groups' names, filtered by `where`. */
function enrollmentQuery(db: Db, where: SQL) {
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

const loginOf = (row: { id: string; username: string; banned: boolean | null } | undefined): LoginSummary | null =>
  row ? { userId: row.id, username: row.username, banned: row.banned === true } : null;

async function loadLogin(db: Db, userId: string | null): Promise<LoginSummary | null> {
  if (!userId) return null;
  const [row] = await db
    .select({ id: user.id, username: user.username, banned: user.banned })
    .from(user)
    .where(eq(user.id, userId));
  return loginOf(row);
}

/** One student of the scope with parent, siblings, cards, enrolments and logins. Hidden: not found. */
export async function getStudent(db: Db, actor: Actor, scope: CenterScope, id: string): Promise<StudentDetail> {
  requirePermission(actor, "students.view");
  if (!isUuid(id)) throw new NotFoundError();
  const [row] = await db
    .select({
      student: students,
      levelName: levels.name,
      levelNameEn: levels.nameEn,
      centerName: centers.name,
      centerNameEn: centers.nameEn,
      parent: {
        id: parents.id,
        name: parents.name,
        phone: parents.phone,
        phone2: parents.phone2,
        userId: parents.userId,
      },
    })
    .from(students)
    .innerJoin(levels, and(eq(levels.id, students.levelId), eq(levels.centerId, students.centerId)))
    .innerJoin(parents, and(eq(parents.id, students.parentId), eq(parents.centerId, students.centerId)))
    .innerJoin(centers, eq(centers.id, students.centerId))
    .where(and(eq(students.id, id), centerFilter(students.centerId, scope), notHiddenStudent()));
  if (!row) throw new NotFoundError();
  const s = row.student;
  assertInScope(scope, s.centerId);

  const [siblings, cards, enrolled, login, parentLogin] = await Promise.all([
    db
      .select({ id: students.id, fullName: students.fullName, code: students.code })
      .from(students)
      .where(
        and(
          eq(students.parentId, row.parent.id),
          eq(students.centerId, s.centerId),
          sql`${students.id} <> ${s.id}`,
          visibleStudent(),
        ),
      )
      .orderBy(asc(students.fullName), asc(students.id)),
    db
      .select({
        code: studentCards.code,
        status: studentCards.status,
        retiredReason: studentCards.retiredReason,
        assignedAt: studentCards.assignedAt,
        retiredAt: studentCards.retiredAt,
      })
      .from(studentCards)
      .where(and(eq(studentCards.studentId, s.id), eq(studentCards.centerId, s.centerId)))
      .orderBy(asc(studentCards.assignedAt), asc(studentCards.number)),
    enrollmentQuery(db, and(eq(enrollments.studentId, s.id), eq(enrollments.centerId, s.centerId))!).orderBy(
      desc(enrollments.startDate),
      desc(enrollments.createdAt),
    ),
    loadLogin(db, s.userId),
    loadLogin(db, row.parent.userId),
  ]);

  return {
    id: s.id,
    centerId: s.centerId,
    centerName: row.centerName,
    centerNameEn: row.centerNameEn,
    code: s.code,
    fullName: s.fullName,
    levelId: s.levelId,
    levelName: row.levelName,
    levelNameEn: row.levelNameEn,
    gender: s.gender,
    phone: s.phone,
    school: s.school,
    address: s.address,
    notes: s.notes,
    status: s.status,
    deleted: s.deletedAt !== null,
    createdAt: s.createdAt,
    parent: {
      id: row.parent.id,
      name: row.parent.name,
      phone: row.parent.phone,
      phone2: row.parent.phone2,
      siblings,
    },
    cards,
    enrollments: enrolled.map((e) => ({
      id: e.id,
      groupId: e.groupId,
      group: toGroupParts(e),
      startDate: e.startDate,
      endDate: e.endDate,
      monthlyFeeOverride: e.monthlyFeeOverride,
      groupFee: e.groupFee,
    })),
    login,
    parentLogin,
  };
}

/** `q` as a student code (any accepted form), matched against the ID and every card the student ever held. */
function codeMatches(q: string): SQL | null {
  const parsed = parseScannedCode(q);
  if (!parsed) return null;
  const code = formatStudentCode(parsed.prefix, parsed.number);
  return or(
    eq(students.code, code),
    sql`exists (
      select 1 from ${studentCards}
      where ${studentCards.studentId} = ${students.id} and ${studentCards.centerId} = ${students.centerId}
        and ${studentCards.code} = ${code}
    )`,
  )!;
}

/**
 * The scope's students by name, at most 200. Hidden students never appear; deleted ones only
 * under `status: "deleted"`. `q` matches the name (Arabic folded both ways), the ID or any
 * card code the student ever had (scanner forms accepted), and the student's or parent's phone.
 */
export async function listStudents(
  db: Db,
  actor: Actor,
  scope: CenterScope,
  filter: StudentFilter = {},
): Promise<StudentRow[]> {
  requirePermission(actor, "students.view");
  const conds: SQL[] = [centerFilter(students.centerId, scope), notHiddenStudent()];
  if (filter.status === "deleted") {
    conds.push(isNotNull(students.deletedAt));
  } else {
    conds.push(isNull(students.deletedAt));
    if (filter.status === "active" || filter.status === "inactive") conds.push(eq(students.status, filter.status));
  }
  if (isUuid(filter.levelId)) conds.push(eq(students.levelId, filter.levelId));
  if (isUuid(filter.groupId)) {
    conds.push(sql`exists (
      select 1 from ${enrollments}
      where ${enrollments.studentId} = ${students.id} and ${enrollments.centerId} = ${students.centerId}
        and ${enrollments.groupId} = ${filter.groupId} and ${enrollments.endDate} is null
    )`);
  }
  const q = filter.q?.trim();
  if (q) {
    const matches = [
      nameMatches(students.fullName, q),
      codeMatches(q),
      phoneMatches([students.phone, parents.phone, parents.phone2], q),
    ].filter((m): m is SQL => m !== null);
    conds.push(matches.length ? or(...matches)! : sql`false`);
  }

  const rows = await db
    .select({
      id: students.id,
      code: students.code,
      fullName: students.fullName,
      levelName: levels.name,
      levelNameEn: levels.nameEn,
      status: students.status,
      deletedAt: students.deletedAt,
      parentPhone: parents.phone,
      centerName: centers.name,
      centerNameEn: centers.nameEn,
    })
    .from(students)
    .innerJoin(levels, and(eq(levels.id, students.levelId), eq(levels.centerId, students.centerId)))
    .innerJoin(parents, and(eq(parents.id, students.parentId), eq(parents.centerId, students.centerId)))
    .innerJoin(centers, eq(centers.id, students.centerId))
    .where(and(...conds))
    .orderBy(asc(students.fullName), asc(students.code))
    .limit(LIST_LIMIT);

  const groupsOf = new Map<string, GroupNameParts[]>();
  if (rows.length > 0) {
    const open = await enrollmentQuery(
      db,
      and(
        inArray(
          enrollments.studentId,
          rows.map((r) => r.id),
        ),
        isNull(enrollments.endDate),
      )!,
    ).orderBy(asc(groups.startTime), asc(enrollments.id));
    for (const e of open) {
      const list = groupsOf.get(e.studentId) ?? [];
      list.push(toGroupParts(e));
      groupsOf.set(e.studentId, list);
    }
  }

  return rows.map(({ deletedAt, ...r }) => ({
    ...r,
    deleted: deletedAt !== null,
    groups: groupsOf.get(r.id) ?? [],
  }));
}
