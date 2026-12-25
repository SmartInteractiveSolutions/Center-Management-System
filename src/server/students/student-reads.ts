import { and, asc, desc, eq, inArray, isNotNull, isNull, or, sql, type SQL } from "drizzle-orm";
import {
  activityLog,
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
import type { Db } from "@/db/types";
import { ForbiddenError, NotFoundError } from "@/lib/errors";
import { can, canAny, requirePermission } from "@/lib/permissions";
import { formatStudentCode, parseScannedCode } from "@/lib/student-code";
import type { Actor } from "../actor";
import { assertInScope, centerFilter, isUuid, requireWriteCenter, type CenterScope } from "../scope";
import {
  enrollmentQuery,
  groupCenter,
  groupParts,
  studentEnrollments,
  toGroupParts,
  type EnrollmentRow,
  type GroupNameParts,
} from "./enrollments";
import { nameMatches, phoneMatches } from "./name-search";
import { LIST_LIMIT, loginSummary, toListPage, type ListPage, type LoginSummary } from "./parents";
import { notHiddenStudent, visibleStudent } from "./visible";

// Reading students (spec §6, §8): the profile and the list. Hidden students are never read;
// soft-deleted ones show on the profile and behind the list's "deleted" filter.

export type { EnrollmentRow, GroupNameParts } from "./enrollments";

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


async function loadLogin(db: Db, userId: string | null): Promise<LoginSummary | null> {
  if (!userId) return null;
  const [row] = await db
    .select({ id: user.id, username: user.username, banned: user.banned, banReason: user.banReason })
    .from(user)
    .where(eq(user.id, userId));
  return row ? loginSummary(row) : null;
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
    studentEnrollments(db, s),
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
    enrollments: enrolled,
    login,
    parentLogin,
  };
}

/** `q` as a student code (any accepted form), matched against the ID and every card the student ever held. */
export function codeMatches(q: string): SQL | null {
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

/** A student matching `q` (trimmed, non-empty): name, ID or any old card, own or parent phone. Needs `parents` joined. */
export function queryMatches(q: string): SQL {
  const matches = [
    nameMatches(students.fullName, q),
    codeMatches(q),
    phoneMatches([students.phone, parents.phone, parents.phone2], q),
  ].filter((m): m is SQL => m !== null);
  return matches.length ? or(...matches)! : sql`false`;
}

/**
 * The scope's students by name, at most 200 (`truncated` when more matched). Hidden students never appear; deleted ones only
 * under `status: "deleted"`. `q` matches the name (Arabic folded both ways), the ID or any
 * card code the student ever had (scanner forms accepted), and the student's or parent's phone.
 */
export async function listStudents(
  db: Db,
  actor: Actor,
  scope: CenterScope,
  filter: StudentFilter = {},
): Promise<ListPage<StudentRow>> {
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
  if (q) conds.push(queryMatches(q));

  const fetched = await db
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
    .limit(LIST_LIMIT + 1);
  const { rows, truncated } = toListPage(fetched);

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

  return {
    rows: rows.map(({ deletedAt, ...r }) => ({
      ...r,
      deleted: deletedAt !== null,
      groups: groupsOf.get(r.id) ?? [],
    })),
    truncated,
  };
}

/** A student the «ضيف طالب» search offers; `enrolled` is already open in the group. */
export type EnrolCandidate = {
  id: string;
  code: string;
  fullName: string;
  levelName: string;
  levelNameEn: string | null;
  parentPhone: string;
  enrolled: boolean;
};

export const ENROL_CANDIDATES_LIMIT = 20;

/**
 * The «ضيف طالب» search (`students.edit` and `students.view`): the group's branch's active
 * students matching `q` as `listStudents` matches it (name, ID, any old card, phones), by
 * name, at most 20. The branch is filtered in the query, before the limit, so in "All
 * branches" other branches never crowd it out. Hidden, deleted and inactive students never
 * appear. A group outside the scope is not found.
 */
export async function enrolCandidates(
  db: Db,
  actor: Actor,
  scope: CenterScope,
  groupId: string,
  q: string,
): Promise<EnrolCandidate[]> {
  requirePermission(actor, "students.edit");
  requirePermission(actor, "students.view");
  const centerId = await groupCenter(db, scope, groupId);
  const query = q.trim();
  if (!query) return [];
  const rows = await db
    .select({
      id: students.id,
      code: students.code,
      fullName: students.fullName,
      levelName: levels.name,
      levelNameEn: levels.nameEn,
      parentPhone: parents.phone,
    })
    .from(students)
    .innerJoin(levels, and(eq(levels.id, students.levelId), eq(levels.centerId, students.centerId)))
    .innerJoin(parents, and(eq(parents.id, students.parentId), eq(parents.centerId, students.centerId)))
    .where(
      and(eq(students.centerId, centerId), visibleStudent(), eq(students.status, "active"), queryMatches(query)),
    )
    .orderBy(asc(students.fullName), asc(students.code))
    .limit(ENROL_CANDIDATES_LIMIT);
  if (rows.length === 0) return [];
  const open = await db
    .select({ studentId: enrollments.studentId })
    .from(enrollments)
    .where(
      and(
        eq(enrollments.groupId, groupId),
        eq(enrollments.centerId, centerId),
        isNull(enrollments.endDate),
        inArray(
          enrollments.studentId,
          rows.map((r) => r.id),
        ),
      ),
    );
  const enrolled = new Set(open.map((o) => o.studentId));
  return rows.map((r) => ({ ...r, enrolled: enrolled.has(r.id) }));
}

/** A level the student form and the list's filter offer. */
export type LevelOption = { id: string; name: string; nameEn: string | null };

/** A group the student form and the list's filter offer; the popup offers only active ones. */
export type GroupOption = { id: string; levelId: string; active: boolean; group: GroupNameParts };

/** A group the profile's «+ مجموعة» offers, with its monthly fee in piasters (the fee field's hint). */
export type BranchGroupOption = GroupOption & { monthlyFee: number };

/** One branch's levels (in the branch's sort order) and groups (by level, then subject and time). No permission check. */
export async function branchOptions(db: Db, centerId: string): Promise<{ levels: LevelOption[]; groups: BranchGroupOption[] }> {
  const [lv, gs] = await Promise.all([
    db
      .select({ id: levels.id, name: levels.name, nameEn: levels.nameEn })
      .from(levels)
      .where(eq(levels.centerId, centerId))
      .orderBy(asc(levels.sortOrder), asc(levels.name), asc(levels.id)),
    db
      .select({ id: groups.id, levelId: groups.levelId, active: groups.active, monthlyFee: groups.monthlyFee, ...groupParts })
      .from(groups)
      .innerJoin(levels, and(eq(levels.id, groups.levelId), eq(levels.centerId, groups.centerId)))
      .innerJoin(subjects, and(eq(subjects.id, groups.subjectId), eq(subjects.centerId, groups.centerId)))
      .innerJoin(teachers, and(eq(teachers.id, groups.teacherId), eq(teachers.centerId, groups.centerId)))
      .where(eq(groups.centerId, centerId))
      .orderBy(asc(levels.sortOrder), asc(levels.name), asc(subjects.name), asc(groups.startTime), asc(groups.id)),
  ]);
  return {
    levels: lv,
    groups: gs.map((g) => ({
      id: g.id,
      levelId: g.levelId,
      active: g.active,
      monthlyFee: g.monthlyFee,
      group: toGroupParts(g),
    })),
  };
}

/**
 * The scope's one branch's levels and groups for the Students page filters and the «طالب
 * جديد» popup. Needs `students.view` or `students.add`, not `levels.view` or `groups.view`: the
 * front desk registers students without managing the timetable. "All branches" is `chooseBranch`.
 */
export async function studentFormOptions(
  db: Db,
  actor: Actor,
  scope: CenterScope,
): Promise<{ levels: LevelOption[]; groups: GroupOption[] }> {
  if (!canAny(actor, ["students.view", "students.add"])) throw new ForbiddenError();
  const options = await branchOptions(db, requireWriteCenter(scope));
  return {
    levels: options.levels,
    groups: options.groups.map((g) => ({ id: g.id, levelId: g.levelId, active: g.active, group: g.group })),
  };
}

/**
 * The levels and groups of a student's own branch (`students.edit`), for the profile's edit
 * form and «+ مجموعة»: in "All branches" too, since a student always has one branch. A
 * branch outside the scope is not found.
 */
export async function studentBranchOptions(
  db: Db,
  actor: Actor,
  scope: CenterScope,
  centerId: string,
): Promise<{ levels: LevelOption[]; groups: BranchGroupOption[] }> {
  requirePermission(actor, "students.edit");
  if (!isUuid(centerId)) throw new NotFoundError();
  assertInScope(scope, centerId);
  // "All branches" holds the live branches only.
  if (scope.kind === "all" && !scope.centerIds.includes(centerId)) throw new NotFoundError();
  return branchOptions(db, centerId);
}

// ---- History («السجل») ----

/** Plain values only: what a history line shows (codes, usernames, dates, amounts). */
export type HistoryDetails = Record<string, string | number | boolean | null>;

export type HistoryEntry = {
  id: string;
  action: string;
  createdAt: Date;
  /** Who did it; null for a removed account. */
  actorName: string | null;
  /** Empty for a money entry when the viewer lacks `payments.view`. */
  details: HistoryDetails;
  /** The group an enrolment entry is about, when it still exists. */
  group: GroupNameParts | null;
};

export const HISTORY_LIMIT = 50;

/**
 * Money actions, by the start of their name so a later one is covered without a change here:
 * `payment.collect`, `charge.waive`, `refund…`, `requirement…`.
 */
export const MONEY_ACTION = /^(payment|charge|refund|requirement)/i;

export function plainDetails(raw: unknown): HistoryDetails {
  const out: HistoryDetails = {};
  if (typeof raw !== "object" || raw === null) return out;
  for (const [k, v] of Object.entries(raw)) {
    if (v === null || typeof v === "string" || typeof v === "number" || typeof v === "boolean") out[k] = v;
  }
  return out;
}

/**
 * The student's activity, newest first, at most 50 (`students.view`): every entry recorded on
 * the student (registration, edits, enrolments, cards, its login and its money). Without
 * `payments.view` a money entry comes with no details: amounts and reasons never leave the
 * server. A student hidden by a clean-up, or outside the scope, is not found.
 */
export async function studentHistory(
  db: Db,
  actor: Actor,
  scope: CenterScope,
  studentId: string,
): Promise<HistoryEntry[]> {
  requirePermission(actor, "students.view");
  if (!isUuid(studentId)) throw new NotFoundError();
  const [s] = await db
    .select({ id: students.id, centerId: students.centerId })
    .from(students)
    .where(and(eq(students.id, studentId), centerFilter(students.centerId, scope), notHiddenStudent()));
  if (!s) throw new NotFoundError();
  assertInScope(scope, s.centerId);

  const rows = await db
    .select({
      id: activityLog.id,
      action: activityLog.action,
      createdAt: activityLog.createdAt,
      details: activityLog.details,
      actorName: user.name,
    })
    .from(activityLog)
    .leftJoin(user, eq(user.id, activityLog.userId))
    .where(
      and(
        eq(activityLog.entity, "student"),
        eq(activityLog.entityId, s.id),
        eq(activityLog.centerId, s.centerId),
      ),
    )
    .orderBy(desc(activityLog.createdAt), desc(activityLog.id))
    .limit(HISTORY_LIMIT);

  const seesMoney = can(actor, "payments.view");
  const entries = rows.map((r) => ({
    ...r,
    details: seesMoney || !MONEY_ACTION.test(r.action) ? plainDetails(r.details) : {},
  }));
  const groupIds = [
    ...new Set(entries.map((e) => e.details.groupId).filter((g): g is string => isUuid(g))),
  ];
  const names = new Map<string, GroupNameParts>();
  if (groupIds.length > 0) {
    const found = await db
      .select({ id: groups.id, ...groupParts })
      .from(groups)
      .innerJoin(levels, and(eq(levels.id, groups.levelId), eq(levels.centerId, groups.centerId)))
      .innerJoin(subjects, and(eq(subjects.id, groups.subjectId), eq(subjects.centerId, groups.centerId)))
      .innerJoin(teachers, and(eq(teachers.id, groups.teacherId), eq(teachers.centerId, groups.centerId)))
      .where(and(inArray(groups.id, groupIds), eq(groups.centerId, s.centerId)));
    for (const g of found) names.set(g.id, toGroupParts(g));
  }
  return entries.map((e) => ({
    ...e,
    group: typeof e.details.groupId === "string" ? (names.get(e.details.groupId) ?? null) : null,
  }));
}
