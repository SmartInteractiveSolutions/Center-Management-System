import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { enrollments, groups, levels, parents, studentCards, students } from "@/db/schema";
import type { Db, Executor } from "@/db/types";
import { cairoDate } from "@/lib/cairo-today";
import { NotFoundError } from "@/lib/errors";
import { periodOf } from "@/lib/payments/period";
import { requirePermission } from "@/lib/permissions";
import { recordActivity } from "../activity";
import type { Actor } from "../actor";
import { pgErrorInfo, translateDbError } from "../db-errors";
import { holdBranch } from "../payments/ledger";
import { ensureMonthlyCharges, forgiveEnded } from "../payments/monthly";
import { chargeRequirementsOnJoin, holdRequirements, holdRequirementsOf } from "../payments/requirements";
import { assertInScope, centerFilter, isUuid, requireWriteCenter, type CenterScope } from "../scope";
import { cardError, readScannedCode } from "./cards";
import { liftDeletedParentBan, syncStudentLoginBan } from "./login-bans";
import { PARENT_DB_ERRORS, phoneOwner, phoneTaken, resolveParentChoice } from "./parents";
import { parseRegistration, parseStudentUpdate } from "./student-input";
import { notHiddenStudent } from "./visible";

// Students (spec §6): registered by scanning a blank card, edited, deactivated, soft-deleted
// and restored. The student's ID is the code of the card they registered with, and never changes.
// The form's input lives in ./student-input and the reads in ./student-reads; both are
// re-exported here so callers import every student service from one place.

export { STUDENT_TEXT_MAX, registerInputFromForm, studentInputFromForm } from "./student-input";
export {
  getStudent,
  listStudents,
  type EnrollmentRow,
  type GroupNameParts,
  type StudentCardRow,
  type StudentDetail,
  type StudentFilter,
  type StudentRow,
} from "./student-reads";

// ---- Shared checks ----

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
 * Locks a student about to leave (`lockStudent`), holding their branch first as every money write
 * does: leaving can forgive fees and give credit back.
 */
async function lockLeaver(ex: Executor, scope: CenterScope, id: string) {
  if (!isUuid(id)) throw new NotFoundError();
  const [s] = await ex
    .select({ centerId: students.centerId })
    .from(students)
    .where(and(eq(students.id, id), centerFilter(students.centerId, scope)));
  if (!s) throw new NotFoundError();
  await holdBranch(ex, s.centerId);
  return lockStudent(ex, scope, id);
}

/**
 * Ends the student's open enrolments today (Cairo); one that starts later ends on its own
 * start date, never before it. Ended enrolments are never touched. Fees they turn out not to
 * owe are forgiven (payments §5.4, `forgiveEnded`).
 */
async function endOpenEnrollments(
  ex: Executor,
  s: { id: string; centerId: string },
  actor: Actor,
): Promise<void> {
  const today = cairoDate(new Date());
  const ended = await ex
    .update(enrollments)
    .set({ endDate: sql`greatest(${enrollments.startDate}, ${today}::date)` })
    .where(and(eq(enrollments.studentId, s.id), eq(enrollments.centerId, s.centerId), isNull(enrollments.endDate)))
    .returning({ id: enrollments.id });
  await forgiveEnded(ex, s.centerId, s.id, ended.map((e) => e.id), actor.userId);
}

// ---- Writes ----

/**
 * Registers a student from a blank card of the scope's one branch, in one transaction: the
 * card row is locked `FOR UPDATE` (two desks scanning one card queue up, and the second gets
 * `cardInUse`); the level, the groups (active, same branch) and a linked parent must be the
 * branch's (else not found); a new parent is created; the card goes active; each group gets
 * an enrolment starting today (Cairo). This month's fees, and the level's and the groups'
 * one-off charges still due, are created at once (payments §5.4, §5.8). Records
 * `student.register`, and `parent.create` for a new parent.
 */
export async function registerStudent(
  db: Db,
  actor: Actor,
  scope: CenterScope,
  input: unknown,
): Promise<{ id: string; code: string }> {
  requirePermission(actor, "students.add");
  const centerId = requireWriteCenter(scope);
  const { data, parent } = parseRegistration(input);
  try {
    return await db.transaction(async (tx) => {
      await holdRequirements(tx, centerId);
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

      const startDate = cairoDate(new Date());
      if (data.groups.length > 0) {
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
        // This month's fees, if eligible (payments §5.4); the new student row is ours alone.
        await ensureMonthlyCharges(tx, { period: periodOf(startDate), centerId, studentId: student.id });
      }
      await chargeRequirementsOnJoin(tx, centerId, student.id, startDate, { levelId: data.levelId });
      for (const { groupId } of data.groups) {
        await chargeRequirementsOnJoin(tx, centerId, student.id, startDate, { groupId });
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
 * Another level brings its one-off charges still due (payments §5.8).
 */
export async function updateStudent(
  db: Db,
  actor: Actor,
  scope: CenterScope,
  id: string,
  input: unknown,
): Promise<void> {
  requirePermission(actor, "students.edit");
  const { data, parent } = parseStudentUpdate(input);
  try {
    await db.transaction(async (tx) => {
      await holdRequirementsOf(tx, scope, id);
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
      if (data.levelId !== s.levelId) {
        await chargeRequirementsOnJoin(tx, s.centerId, s.id, cairoDate(new Date()), { levelId: data.levelId });
      }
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
    const s = await lockLeaver(tx, scope, id);
    const status = active ? "active" : "inactive";
    // Already so: nothing to change, nothing to record.
    if (s.status === status) return;
    await tx
      .update(students)
      .set({ status })
      .where(and(eq(students.id, s.id), eq(students.centerId, s.centerId)));
    if (!active) await endOpenEnrollments(tx, s, actor);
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
    const s = await lockLeaver(tx, scope, id);
    // Already deleted: nothing to change, nothing to record.
    if (s.deletedAt !== null) return;
    await tx
      .update(students)
      .set({ deletedAt: sql`now()` })
      .where(and(eq(students.id, s.id), eq(students.centerId, s.centerId)));
    await endOpenEnrollments(tx, s, actor);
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
  // The family being brought back, kept for the unique-index race below.
  let revived: { centerId: string; phone: string } | null = null;
  try {
    await db.transaction(async (tx) => {
      const s = await lockStudent(tx, scope, id);
      // Not deleted: nothing to change, nothing to record.
      if (s.deletedAt === null) return;
      const [parent] = await tx
        .select({ id: parents.id, phone: parents.phone, deletedAt: parents.deletedAt, userId: parents.userId })
        .from(parents)
        .where(and(eq(parents.id, s.parentId), eq(parents.centerId, s.centerId)))
        .for("update");
      if (parent && parent.deletedAt !== null) {
        const owner = await phoneOwner(tx, s.centerId, parent.phone);
        if (owner) throw phoneTaken(owner);
        revived = { centerId: s.centerId, phone: parent.phone };
        await tx
          .update(parents)
          .set({ deletedAt: null })
          .where(and(eq(parents.id, parent.id), eq(parents.centerId, s.centerId)));
        await liftDeletedParentBan(tx, parent.userId);
        await recordActivity(tx, {
          actor,
          centerId: s.centerId,
          action: "parent.restore",
          entity: "parent",
          entityId: parent.id,
          details: { student: s.code },
        });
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
    // Another desk gave the phone to a new family between the check and the update: the
    // same answer as the check's, with that family's id (looked up after the rollback).
    const info = pgErrorInfo(err);
    if (revived && info?.code === "23505" && info.constraint === "parents_center_phone_unique") {
      const { centerId, phone } = revived;
      throw phoneTaken(await phoneOwner(db, centerId, phone));
    }
    throw err;
  }
}
