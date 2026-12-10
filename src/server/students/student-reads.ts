import { and, asc, desc, eq, inArray, isNotNull, isNull, or, sql, type SQL } from "drizzle-orm";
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
import type { Db } from "@/db/types";
import { NotFoundError } from "@/lib/errors";
import { requirePermission } from "@/lib/permissions";
import { formatStudentCode, parseScannedCode } from "@/lib/student-code";
import type { Actor } from "../actor";
import { hhmm } from "../setup/groups";
import { assertInScope, centerFilter, isUuid, type CenterScope } from "../scope";
import { nameMatches, phoneMatches } from "./name-search";
import { LIST_LIMIT, type LoginSummary } from "./parents";
import { notHiddenStudent, visibleStudent } from "./visible";

// Reading students (spec §6, §8): the profile and the list. Hidden students are never read;
// soft-deleted ones show on the profile and behind the list's "deleted" filter.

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
