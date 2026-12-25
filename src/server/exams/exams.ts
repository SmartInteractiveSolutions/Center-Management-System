import { and, asc, count, desc, eq, gte, inArray, lte, max, sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import { centers, exams, grades, groups, levels, students, subjects, teachers } from "@/db/schema";
import type { Db, Executor } from "@/db/types";
import { ForbiddenError, NotFoundError, ValidationError } from "@/lib/errors";
import { MAX_SCORE_LIMIT } from "@/lib/exams/score";
import { canAny, requirePermission } from "@/lib/permissions";
import { recordActivity } from "../activity";
import type { Actor } from "../actor";
import { sessionRoster } from "../attendance/sessions";
import { holdBranch } from "../payments/ledger";
import { centerFilter, isUuid, requireWriteCenter, type CenterScope } from "../scope";
import { groupParts, isIsoDate, toGroupParts, type GroupNameParts } from "../students/enrollments";
import { branchOptions, type GroupOption } from "../students/student-reads";
import { notHiddenStudent } from "../students/visible";
import { parseInput } from "../validate";

// Exams (platform spec §6.11): one exam of one group, and a result for each of its students: a
// score or absent. Adding exams and entering grades need `exams.add` (or `.edit`); changing an
// exam's details needs `exams.edit`; deleting it, with its grades, `exams.delete`.

const TITLE_MAX = 80;

export type ExamInput = { title: string; date: string; maxScore: number };

export type ExamRow = {
  id: string;
  title: string;
  /** `YYYY-MM-DD` */
  date: string;
  maxScore: number;
  groupId: string;
  group: GroupNameParts;
  branchName: string;
  branchNameEn: string | null;
  /** Students with a score, those marked absent, and the average score (null before the first). */
  graded: number;
  absent: number;
  average: number | null;
};

export type GradeRow = {
  studentId: string;
  name: string;
  code: string;
  score: number | null;
  absent: boolean;
};

export type ExamSheet = { exam: ExamRow; rows: GradeRow[] };

/** One student's new result: a score, absent, or neither (which clears it). */
export type GradeEntry = { studentId: string; score: number | null; absent: boolean };

export type StudentExamRow = {
  examId: string;
  title: string;
  date: string;
  maxScore: number;
  group: GroupNameParts;
  score: number | null;
  absent: boolean;
};

/** The most exams the list shows. */
export const EXAMS_LIMIT = 200;
/** The most results one save takes; a group is far smaller. */
const ENTRIES_LIMIT = 1000;

/** At most two decimals, checked without float surprises. */
const twoDecimals = (n: number) => Math.abs(n * 100 - Math.round(n * 100)) < 1e-6;

const examSchema = z.object({
  title: z.string("required").trim().min(1, "required").max(TITLE_MAX, "tooLong"),
  date: z.string("invalidDate").refine(isIsoDate, "invalidDate"),
  maxScore: z
    .number("maxScoreRange")
    .gt(0, "maxScoreRange")
    .max(MAX_SCORE_LIMIT, "maxScoreRange")
    .refine(twoDecimals, "maxScoreRange"),
});

const newExamSchema = examSchema.extend({ groupId: z.string("required").min(1, "required") });

const parseExam = (input: unknown) => parseInput(examSchema, input, { maxLengths: { title: TITLE_MAX } });

// ---- Reads ----

/** Exams with their groups' names and figures. No permission check: callers check. */
async function readExams(db: Db, where: SQL | undefined, limit: number): Promise<ExamRow[]> {
  const rows = await db
    .select({
      id: exams.id,
      title: exams.title,
      date: exams.date,
      maxScore: exams.maxScore,
      groupId: exams.groupId,
      branchName: centers.name,
      branchNameEn: centers.nameEn,
      ...groupParts,
    })
    .from(exams)
    .innerJoin(centers, eq(centers.id, exams.centerId))
    .innerJoin(groups, and(eq(groups.id, exams.groupId), eq(groups.centerId, exams.centerId)))
    .innerJoin(levels, and(eq(levels.id, groups.levelId), eq(levels.centerId, groups.centerId)))
    .innerJoin(subjects, and(eq(subjects.id, groups.subjectId), eq(subjects.centerId, groups.centerId)))
    .innerJoin(teachers, and(eq(teachers.id, groups.teacherId), eq(teachers.centerId, groups.centerId)))
    .where(where)
    .orderBy(desc(exams.date), desc(exams.createdAt), asc(exams.id))
    .limit(limit);
  if (rows.length === 0) return [];
  // Hidden students (an old term's) count in no figure, as in the sheet.
  const figures = await db
    .select({
      examId: grades.examId,
      graded: count(grades.score),
      absent: sql<number>`COUNT(*) FILTER (WHERE ${grades.absent})`.mapWith(Number),
      average: sql<string | null>`AVG(${grades.score})`,
    })
    .from(grades)
    .innerJoin(students, and(eq(students.id, grades.studentId), eq(students.centerId, grades.centerId)))
    .where(and(inArray(grades.examId, rows.map((r) => r.id)), notHiddenStudent()))
    .groupBy(grades.examId);
  const of = new Map(figures.map((f) => [f.examId, f]));
  return rows.map((r) => {
    const f = of.get(r.id);
    return {
      id: r.id,
      title: r.title,
      date: r.date,
      maxScore: r.maxScore,
      groupId: r.groupId,
      group: toGroupParts(r),
      branchName: r.branchName,
      branchNameEn: r.branchNameEn,
      graded: f?.graded ?? 0,
      absent: f?.absent ?? 0,
      average: f?.average == null ? null : Number(f.average),
    };
  });
}

/** The scope's exams (`exams.view`), newest first, at most `EXAMS_LIMIT`; a malformed group id finds none. */
export async function listExams(
  db: Db,
  actor: Actor,
  scope: CenterScope,
  q: { groupId?: string | null; from?: string | null; to?: string | null } = {},
): Promise<ExamRow[]> {
  requirePermission(actor, "exams.view");
  if (q.groupId && !isUuid(q.groupId)) return [];
  for (const d of [q.from, q.to]) if (d && !isIsoDate(d)) throw new ValidationError("invalidDate");
  return readExams(
    db,
    and(
      centerFilter(exams.centerId, scope),
      q.groupId ? eq(exams.groupId, q.groupId) : undefined,
      q.from ? gte(exams.date, q.from) : undefined,
      q.to ? lte(exams.date, q.to) : undefined,
    ),
    EXAMS_LIMIT,
  );
}

/**
 * An exam with its students by name (`exams.view`): who was in the group on the exam's day, and
 * anyone already graded, even if they left since. Another branch's or a malformed id is not found.
 */
export async function getExam(db: Db, actor: Actor, scope: CenterScope, examId: string): Promise<ExamSheet> {
  requirePermission(actor, "exams.view");
  if (!isUuid(examId)) throw new NotFoundError();
  const [exam] = await readExams(db, and(eq(exams.id, examId), centerFilter(exams.centerId, scope)), 1);
  if (!exam) throw new NotFoundError();
  const [{ centerId }] = await db.select({ centerId: exams.centerId }).from(exams).where(eq(exams.id, exam.id));
  const [roster, graded] = await Promise.all([
    sessionRoster(db, centerId, exam.groupId, exam.date),
    db
      .select({
        studentId: grades.studentId,
        name: students.fullName,
        code: students.code,
        score: grades.score,
        absent: grades.absent,
      })
      .from(grades)
      .innerJoin(students, and(eq(students.id, grades.studentId), eq(students.centerId, grades.centerId)))
      .where(and(eq(grades.examId, exam.id), eq(grades.centerId, centerId), notHiddenStudent())),
  ]);
  const has = new Set(graded.map((g) => g.studentId));
  const rows: GradeRow[] = [
    ...graded,
    ...roster.filter((r) => !has.has(r.studentId)).map((r) => ({ ...r, score: null, absent: false })),
  ];
  rows.sort((a, b) => a.name.localeCompare(b.name, "ar") || a.code.localeCompare(b.code));
  return { exam, rows };
}

/** A student's results (`exams.view`), newest first; only exams with a result for them. */
export async function studentExams(
  db: Db,
  actor: Actor,
  scope: CenterScope,
  studentId: string,
): Promise<StudentExamRow[]> {
  requirePermission(actor, "exams.view");
  if (!isUuid(studentId)) throw new NotFoundError();
  const [s] = await db
    .select({ id: students.id, centerId: students.centerId })
    .from(students)
    .where(and(eq(students.id, studentId), centerFilter(students.centerId, scope), notHiddenStudent()));
  if (!s) throw new NotFoundError();
  const rows = await db
    .select({
      examId: exams.id,
      title: exams.title,
      date: exams.date,
      maxScore: exams.maxScore,
      score: grades.score,
      absent: grades.absent,
      ...groupParts,
    })
    .from(grades)
    .innerJoin(exams, and(eq(exams.id, grades.examId), eq(exams.centerId, grades.centerId)))
    .innerJoin(groups, and(eq(groups.id, exams.groupId), eq(groups.centerId, exams.centerId)))
    .innerJoin(levels, and(eq(levels.id, groups.levelId), eq(levels.centerId, groups.centerId)))
    .innerJoin(subjects, and(eq(subjects.id, groups.subjectId), eq(subjects.centerId, groups.centerId)))
    .innerJoin(teachers, and(eq(teachers.id, groups.teacherId), eq(teachers.centerId, groups.centerId)))
    .where(and(eq(grades.studentId, s.id), eq(grades.centerId, s.centerId)))
    .orderBy(desc(exams.date), desc(exams.createdAt), asc(exams.id));
  return rows.map((r) => ({
    examId: r.examId,
    title: r.title,
    date: r.date,
    maxScore: r.maxScore,
    group: toGroupParts(r),
    score: r.score,
    absent: r.absent,
  }));
}

/** The branch's groups for «امتحان جديد» (`exams.add`); stopped ones are left out. */
export async function examGroupOptions(db: Db, actor: Actor, scope: CenterScope): Promise<GroupOption[]> {
  requirePermission(actor, "exams.add");
  const { groups: all } = await branchOptions(db, requireWriteCenter(scope));
  return all
    .filter((g) => g.active)
    .map(({ id, levelId, active, group }) => ({ id, levelId, active, group }));
}

/** The scope's groups that have an exam, for the list's filter (`exams.view`). */
export async function examGroups(db: Db, actor: Actor, scope: CenterScope): Promise<{ id: string; group: GroupNameParts }[]> {
  requirePermission(actor, "exams.view");
  const rows = await db
    .selectDistinctOn([groups.id], { id: groups.id, ...groupParts })
    .from(exams)
    .innerJoin(groups, and(eq(groups.id, exams.groupId), eq(groups.centerId, exams.centerId)))
    .innerJoin(levels, and(eq(levels.id, groups.levelId), eq(levels.centerId, groups.centerId)))
    .innerJoin(subjects, and(eq(subjects.id, groups.subjectId), eq(subjects.centerId, groups.centerId)))
    .innerJoin(teachers, and(eq(teachers.id, groups.teacherId), eq(teachers.centerId, groups.centerId)))
    .where(centerFilter(exams.centerId, scope));
  return rows.map((r) => ({ id: r.id, group: toGroupParts(r) }));
}

// ---- Writes ----

/** The exam of the branch, locked until the transaction ends, so two desks saving never cross. */
async function lockExam(tx: Executor, centerId: string, examId: string) {
  if (!isUuid(examId)) throw new NotFoundError();
  await holdBranch(tx, centerId);
  const [row] = await tx
    .select()
    .from(exams)
    .where(and(eq(exams.id, examId), eq(exams.centerId, centerId)))
    .for("update");
  if (!row) throw new NotFoundError();
  return row;
}

/** Adds an exam to a running group of the branch (`exams.add`). Records `exam.create`. */
export async function createExam(
  db: Db,
  actor: Actor,
  scope: CenterScope,
  input: ExamInput & { groupId: string },
): Promise<{ id: string }> {
  requirePermission(actor, "exams.add");
  const centerId = requireWriteCenter(scope);
  const { groupId, ...data } = parseInput(newExamSchema, input, { maxLengths: { title: TITLE_MAX } });
  if (!isUuid(groupId)) throw new NotFoundError();
  return db.transaction(async (tx) => {
    const [g] = await tx
      .select({ id: groups.id, active: groups.active })
      .from(groups)
      .where(and(eq(groups.id, groupId), eq(groups.centerId, centerId)))
      .for("share");
    if (!g) throw new NotFoundError();
    if (!g.active) throw new ValidationError("groupInactive", { groupId: { code: "groupInactive" } });
    const [row] = await tx
      .insert(exams)
      .values({ centerId, groupId: g.id, ...data, createdBy: actor.userId })
      .returning({ id: exams.id });
    await recordActivity(tx, {
      actor,
      centerId,
      action: "exam.create",
      entity: "exam",
      entityId: row.id,
      details: { title: data.title, groupId: g.id, date: data.date, maxScore: data.maxScore },
    });
    return row;
  });
}

/**
 * Changes an exam's title, day or full mark (`exams.edit`). The full mark can't go below a score
 * already given (`maxBelowScore`). Records `exam.update`; no change records nothing.
 */
export async function updateExam(
  db: Db,
  actor: Actor,
  scope: CenterScope,
  examId: string,
  input: ExamInput,
): Promise<void> {
  requirePermission(actor, "exams.edit");
  const centerId = requireWriteCenter(scope);
  const data = parseExam(input);
  await db.transaction(async (tx) => {
    const e = await lockExam(tx, centerId, examId);
    if (e.title === data.title && e.date === data.date && e.maxScore === data.maxScore) return;
    const [top] = await tx
      .select({ score: max(grades.score) })
      .from(grades)
      .where(and(eq(grades.examId, e.id), eq(grades.centerId, centerId)));
    if (top?.score != null && top.score > data.maxScore) {
      throw new ValidationError("invalid", { maxScore: { code: "maxBelowScore", params: { score: top.score } } });
    }
    await tx.update(exams).set(data).where(and(eq(exams.id, e.id), eq(exams.centerId, centerId)));
    await recordActivity(tx, {
      actor,
      centerId,
      action: "exam.update",
      entity: "exam",
      entityId: e.id,
      details: { title: data.title, groupId: e.groupId, date: data.date, maxScore: data.maxScore },
    });
  });
}

/** Deletes an exam with its grades (`exams.delete`). Records `exam.delete` with how many there were. */
export async function deleteExam(db: Db, actor: Actor, scope: CenterScope, examId: string): Promise<void> {
  requirePermission(actor, "exams.delete");
  const centerId = requireWriteCenter(scope);
  await db.transaction(async (tx) => {
    const e = await lockExam(tx, centerId, examId);
    const [n] = await tx
      .select({ grades: count() })
      .from(grades)
      .where(and(eq(grades.examId, e.id), eq(grades.centerId, centerId)));
    await tx.delete(exams).where(and(eq(exams.id, e.id), eq(exams.centerId, centerId)));
    await recordActivity(tx, {
      actor,
      centerId,
      action: "exam.delete",
      entity: "exam",
      entityId: e.id,
      details: { title: e.title, groupId: e.groupId, date: e.date, grades: n?.grades ?? 0 },
    });
  });
}

/**
 * Saves the results given and leaves everyone else's alone (`exams.add` or `.edit`), so two people
 * entering different students never undo each other. A score is 0 to the full mark (`scoreRange`,
 * by student); neither a score nor absent clears the result. A student must have been in the group
 * on the exam's day, or be graded already (else not found). All or nothing. Records `exam.grades`
 * with how many changed; saving the same again changes and records nothing.
 */
export async function saveGrades(
  db: Db,
  actor: Actor,
  scope: CenterScope,
  examId: string,
  entries: GradeEntry[],
  now: Date = new Date(),
): Promise<{ changed: number }> {
  if (!canAny(actor, ["exams.add", "exams.edit"])) throw new ForbiddenError();
  const centerId = requireWriteCenter(scope);
  if (!Array.isArray(entries) || entries.length > ENTRIES_LIMIT) throw new ValidationError("invalid");
  const seen = new Set<string>();
  for (const e of entries) {
    if (!isUuid(e?.studentId)) throw new NotFoundError();
    if (seen.has(e.studentId) || typeof e.absent !== "boolean") throw new ValidationError("invalid");
    if (e.absent && e.score !== null) throw new ValidationError("invalid");
    seen.add(e.studentId);
  }
  return db.transaction(async (tx) => {
    const exam = await lockExam(tx, centerId, examId);
    const bad = entries.filter(
      ({ score: s }) =>
        s !== null && (typeof s !== "number" || !Number.isFinite(s) || s < 0 || s > exam.maxScore || !twoDecimals(s)),
    );
    if (bad.length > 0) {
      const error = { code: "scoreRange" as const, params: { max: exam.maxScore } };
      throw new ValidationError(error, Object.fromEntries(bad.map((e) => [e.studentId, error])));
    }
    const existing = await tx
      .select({ studentId: grades.studentId, score: grades.score, absent: grades.absent })
      .from(grades)
      .innerJoin(students, and(eq(students.id, grades.studentId), eq(students.centerId, grades.centerId)))
      .where(and(eq(grades.examId, exam.id), eq(grades.centerId, centerId), notHiddenStudent()));
    const before = new Map(existing.map((g) => [g.studentId, g]));
    const roster = new Set((await sessionRoster(tx, centerId, exam.groupId, exam.date)).map((r) => r.studentId));
    if (entries.some((e) => !before.has(e.studentId) && !roster.has(e.studentId))) throw new NotFoundError();

    const changed = entries.filter((e) => {
      const b = before.get(e.studentId);
      return (b?.score ?? null) !== e.score || (b?.absent ?? false) !== e.absent;
    });
    if (changed.length === 0) return { changed: 0 };
    const cleared = changed.filter((e) => e.score === null && !e.absent).map((e) => e.studentId);
    const given = changed.filter((e) => e.score !== null || e.absent);
    if (cleared.length > 0) {
      await tx
        .delete(grades)
        .where(and(eq(grades.examId, exam.id), eq(grades.centerId, centerId), inArray(grades.studentId, cleared)));
    }
    if (given.length > 0) {
      await tx
        .insert(grades)
        .values(
          given.map((e) => ({
            centerId,
            examId: exam.id,
            studentId: e.studentId,
            score: e.score,
            absent: e.absent,
            gradedBy: actor.userId,
            gradedAt: now,
          })),
        )
        .onConflictDoUpdate({
          target: [grades.examId, grades.studentId],
          set: {
            score: sql`excluded.score`,
            absent: sql`excluded.absent`,
            gradedBy: actor.userId,
            gradedAt: now,
          },
        });
    }
    await recordActivity(tx, {
      actor,
      centerId,
      action: "exam.grades",
      entity: "exam",
      entityId: exam.id,
      details: { title: exam.title, groupId: exam.groupId, grades: changed.length },
    });
    return { changed: changed.length };
  });
}
