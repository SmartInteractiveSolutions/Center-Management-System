import { and, asc, eq, gte, isNotNull, isNull, lt, lte, sql, type SQL } from "drizzle-orm";
import {
  attendance,
  centers,
  charges,
  classSessions,
  enrollments,
  groups,
  levels,
  parents,
  paymentAllocations,
  paymentRequirements,
  payments,
  refunds,
  students,
  subjects,
  teachers,
  user,
} from "@/db/schema";
import type { Db } from "@/db/types";
import { cairoDayStart, nextDate } from "@/lib/cairo-today";
import { ForbiddenError, ValidationError } from "@/lib/errors";
import { can, canAny, requirePermission } from "@/lib/permissions";
import { isAllCentersRole } from "@/lib/roles";
import type { Actor } from "../actor";
import { chargeLabel, chargeLabelColumns, owesByCenter, paidOf, type ChargeLabel } from "../payments/ledger";
import { centerFilter, resolveCenterScope, type CenterScope } from "../scope";
import { groupParts, isIsoDate, toGroupParts, type GroupNameParts } from "../students/enrollments";
import { nameMatches } from "../students/name-search";
import { codeMatches } from "../students/student-reads";
import { notHiddenStudent, visibleStudent } from "../students/visible";

// The reports' numbers (platform spec §6.11). Money needs `financialReports.view`, absence
// `attendanceReports.view`, the overview a role that works in every branch. Money in is counted
// by the day it was taken; what a payment paid counts wherever it went since, so the payments
// report and the income report always agree. Cancelled receipts count nowhere. The receipts of
// students an old term's clean-up hid still count (a past day's total never changes); their
// debts and absences don't.

type Named = { name: string; nameEn: string | null };

/** Narrows a report to a teacher, a level or one group. One-off fees belong to none of them. */
export type GroupFilter = { teacherId?: string | null; levelId?: string | null; groupId?: string | null };

/** Cairo days, both included. */
export type DayRange = { from: string; to: string };

const hasGroupFilter = (f: GroupFilter) => Boolean(f.teacherId || f.levelId || f.groupId);

const groupIs = (f: GroupFilter): SQL | undefined =>
  and(
    f.teacherId ? eq(groups.teacherId, f.teacherId) : undefined,
    f.levelId ? eq(groups.levelId, f.levelId) : undefined,
    f.groupId ? eq(groups.id, f.groupId) : undefined,
  );

function checkRange({ from, to }: { from: string | null; to: string }): void {
  if ((from !== null && !isIsoDate(from)) || !isIsoDate(to)) throw new ValidationError("invalidDate");
}

/** Non-cancelled receipts of the scope taken in the range. */
const takenIn = (scope: CenterScope, r: DayRange): SQL =>
  and(
    centerFilter(payments.centerId, scope),
    isNull(payments.voidedAt),
    gte(payments.receivedAt, cairoDayStart(r.from)),
    lt(payments.receivedAt, cairoDayStart(nextDate(r.to))),
  )!;

const sum = (x: SQL) => sql<number>`COALESCE(SUM(${x}), 0)`.mapWith(Number);
const REMAINING = sql`GREATEST(${charges.amount} - ${paidOf("charges")}, 0)`;

// ---- Filter choices ----

export type ReportOptions = {
  teachers: ({ id: string; branch: Named } & Named)[];
  levels: ({ id: string; branch: Named } & Named)[];
  groups: { id: string; group: GroupNameParts; branch: Named }[];
};

/** The scope's teachers, levels and groups, stopped ones too (they have past money), for the filters. */
export async function reportOptions(db: Db, actor: Actor, scope: CenterScope): Promise<ReportOptions> {
  if (!canAny(actor, ["financialReports.view", "attendanceReports.view"])) throw new ForbiddenError();
  const branch = { name: centers.name, nameEn: centers.nameEn };
  const [t, l, g] = await Promise.all([
    db
      .select({ id: teachers.id, name: teachers.name, nameEn: teachers.nameEn, branch })
      .from(teachers)
      .innerJoin(centers, eq(centers.id, teachers.centerId))
      .where(centerFilter(teachers.centerId, scope))
      .orderBy(asc(teachers.name), asc(teachers.id)),
    db
      .select({ id: levels.id, name: levels.name, nameEn: levels.nameEn, branch })
      .from(levels)
      .innerJoin(centers, eq(centers.id, levels.centerId))
      .where(centerFilter(levels.centerId, scope))
      .orderBy(asc(levels.sortOrder), asc(levels.name), asc(levels.id)),
    db
      .select({ id: groups.id, branch, ...groupParts })
      .from(groups)
      .innerJoin(centers, eq(centers.id, groups.centerId))
      .innerJoin(levels, and(eq(levels.id, groups.levelId), eq(levels.centerId, groups.centerId)))
      .innerJoin(subjects, and(eq(subjects.id, groups.subjectId), eq(subjects.centerId, groups.centerId)))
      .innerJoin(teachers, and(eq(teachers.id, groups.teacherId), eq(teachers.centerId, groups.centerId)))
      .where(centerFilter(groups.centerId, scope))
      .orderBy(asc(levels.sortOrder), asc(levels.name), asc(subjects.name), asc(groups.startTime), asc(groups.id)),
  ]);
  return { teachers: t, levels: l, groups: g.map((x) => ({ id: x.id, branch: x.branch, group: toGroupParts(x) })) };
}

// ---- Payments ----

export type PaymentReportRow = {
  paymentId: string;
  receiptNo: number;
  /** ISO timestamp. */
  receivedAt: string;
  studentId: string;
  studentName: string;
  studentCode: string;
  /** What it paid, oldest fee first; with a filter, the matching fees only. */
  paidFor: ChargeLabel[];
  /** Piasters: the receipt's whole amount or, with a filter, the part that paid matching fees. */
  amount: number;
  /** The part that paid no fee (yet); 0 with a filter. */
  credit: number;
  receivedBy: string | null;
  branch: Named;
};

/** Every receipt of the range, newest first (`financialReports.view`). `search` is a name or an ID. */
export async function paymentsReport(
  db: Db,
  actor: Actor,
  scope: CenterScope,
  q: DayRange & GroupFilter & { search?: string },
): Promise<PaymentReportRow[]> {
  requirePermission(actor, "financialReports.view");
  checkRange(q);
  const search = q.search?.trim().slice(0, 80);
  const matches = search ? [nameMatches(students.fullName, search), codeMatches(search)].filter((m) => m !== null) : [];
  const [taken, paid] = await Promise.all([
    db
      .select({
        paymentId: payments.id,
        receiptNo: payments.receiptNo,
        receivedAt: payments.receivedAt,
        amount: payments.amount,
        studentId: students.id,
        studentName: students.fullName,
        studentCode: students.code,
        receivedBy: user.name,
        branch: { name: centers.name, nameEn: centers.nameEn },
      })
      .from(payments)
      .innerJoin(students, and(eq(students.id, payments.studentId), eq(students.centerId, payments.centerId)))
      .innerJoin(centers, eq(centers.id, payments.centerId))
      .leftJoin(user, eq(user.id, payments.receivedBy))
      .where(
        and(
          takenIn(scope, q),
          search ? (matches.length ? sql`(${sql.join(matches, sql` OR `)})` : sql`false`) : undefined,
        ),
      )
      .orderBy(sql`${payments.receivedAt} DESC`, sql`${payments.receiptNo} DESC`, asc(payments.id)),
    db
      .select({
        paymentId: paymentAllocations.paymentId,
        chargeId: charges.id,
        amount: paymentAllocations.amount,
        ...chargeLabelColumns,
      })
      .from(paymentAllocations)
      .innerJoin(payments, and(eq(payments.id, paymentAllocations.paymentId), eq(payments.centerId, paymentAllocations.centerId)))
      .innerJoin(charges, and(eq(charges.id, paymentAllocations.chargeId), eq(charges.centerId, paymentAllocations.centerId)))
      .leftJoin(enrollments, and(eq(enrollments.id, charges.enrollmentId), eq(enrollments.centerId, charges.centerId)))
      .leftJoin(groups, and(eq(groups.id, enrollments.groupId), eq(groups.centerId, enrollments.centerId)))
      .leftJoin(levels, and(eq(levels.id, groups.levelId), eq(levels.centerId, groups.centerId)))
      .leftJoin(subjects, and(eq(subjects.id, groups.subjectId), eq(subjects.centerId, groups.centerId)))
      .leftJoin(teachers, and(eq(teachers.id, groups.teacherId), eq(teachers.centerId, groups.centerId)))
      .leftJoin(
        paymentRequirements,
        and(eq(paymentRequirements.id, charges.requirementId), eq(paymentRequirements.centerId, charges.centerId)),
      )
      .where(and(takenIn(scope, q), groupIs(q)))
      .orderBy(asc(charges.dueDate), asc(charges.createdAt), asc(charges.id)),
  ]);

  const paidBy = new Map<string, { fees: Map<string, ChargeLabel>; amount: number }>();
  for (const a of paid) {
    const p = paidBy.get(a.paymentId) ?? { fees: new Map<string, ChargeLabel>(), amount: 0 };
    // Credit spent later adds a second row for the same fee: one label, both amounts.
    p.fees.set(a.chargeId, chargeLabel(a));
    p.amount += a.amount;
    paidBy.set(a.paymentId, p);
  }
  const filtered = hasGroupFilter(q);
  return taken.flatMap(({ amount, receivedAt, ...r }) => {
    const p = paidBy.get(r.paymentId);
    if (filtered && !p) return [];
    return [
      {
        ...r,
        receivedAt: receivedAt.toISOString(),
        paidFor: [...(p?.fees.values() ?? [])],
        amount: filtered ? p!.amount : amount,
        credit: filtered ? 0 : Math.max(0, amount - (p?.amount ?? 0)),
      },
    ];
  });
}

// ---- Debts ----

export type DebtRow = {
  studentId: string;
  name: string;
  code: string;
  /** Null without `students.view`. */
  parentPhone: string | null;
  state: "active" | "inactive" | "deleted";
  /** Piasters, of the fees due in the range: their total, what was paid, what is left (above 0). */
  required: number;
  paid: number;
  remaining: number;
};

export type DebtSection = {
  /** The group, or the one-off fee's title. */
  group: GroupNameParts | null;
  title: string | null;
  branch: Named;
  rows: DebtRow[];
};

/**
 * Who still owes for fees due in the range (`financialReports.view`), group by group, then the
 * one-off fees; `from` null means since the start. Forgiven fees never count. Stopped and deleted
 * students still owe, unless `activeOnly`.
 */
export async function debtsReport(
  db: Db,
  actor: Actor,
  scope: CenterScope,
  q: { from: string | null; to: string; activeOnly?: boolean } & GroupFilter,
): Promise<DebtSection[]> {
  requirePermission(actor, "financialReports.view");
  checkRange(q);
  const rows = await db
    .select({
      studentId: students.id,
      name: students.fullName,
      code: students.code,
      parentPhone: parents.phone,
      status: students.status,
      deletedAt: students.deletedAt,
      amount: charges.amount,
      remaining: sql<number>`${REMAINING}`.mapWith(Number),
      groupId: enrollments.groupId,
      requirementId: charges.requirementId,
      title: paymentRequirements.title,
      branch: { name: centers.name, nameEn: centers.nameEn },
      levelName: levels.name,
      levelNameEn: levels.nameEn,
      subjectName: subjects.name,
      subjectNameEn: subjects.nameEn,
      teacherName: teachers.name,
      teacherNameEn: teachers.nameEn,
      startTime: groups.startTime,
      weekdays: groups.weekdays,
    })
    .from(charges)
    .innerJoin(students, and(eq(students.id, charges.studentId), eq(students.centerId, charges.centerId)))
    .innerJoin(parents, and(eq(parents.id, students.parentId), eq(parents.centerId, students.centerId)))
    .innerJoin(centers, eq(centers.id, charges.centerId))
    .leftJoin(enrollments, and(eq(enrollments.id, charges.enrollmentId), eq(enrollments.centerId, charges.centerId)))
    .leftJoin(groups, and(eq(groups.id, enrollments.groupId), eq(groups.centerId, enrollments.centerId)))
    .leftJoin(levels, and(eq(levels.id, groups.levelId), eq(levels.centerId, groups.centerId)))
    .leftJoin(subjects, and(eq(subjects.id, groups.subjectId), eq(subjects.centerId, groups.centerId)))
    .leftJoin(teachers, and(eq(teachers.id, groups.teacherId), eq(teachers.centerId, groups.centerId)))
    .leftJoin(
      paymentRequirements,
      and(eq(paymentRequirements.id, charges.requirementId), eq(paymentRequirements.centerId, charges.centerId)),
    )
    .where(
      and(
        centerFilter(charges.centerId, scope),
        isNull(charges.waivedAt),
        q.from ? gte(charges.dueDate, q.from) : undefined,
        lte(charges.dueDate, q.to),
        q.activeOnly ? and(eq(students.status, "active"), visibleStudent()) : notHiddenStudent(),
        groupIs(q),
      ),
    )
    .orderBy(
      asc(centers.name),
      asc(levels.sortOrder),
      asc(levels.name),
      asc(subjects.name),
      asc(groups.startTime),
      asc(groups.id),
      asc(paymentRequirements.title),
      asc(paymentRequirements.id),
      asc(students.fullName),
      asc(students.code),
    );

  const seesPhones = can(actor, "students.view");
  const sections = new Map<string, DebtSection & { byStudent: Map<string, DebtRow> }>();
  for (const r of rows) {
    const key = r.groupId ?? r.requirementId ?? "";
    let s = sections.get(key);
    if (!s) {
      const group =
        r.levelName !== null && r.subjectName !== null && r.teacherName !== null && r.startTime !== null && r.weekdays !== null
          ? toGroupParts({
              levelName: r.levelName,
              levelNameEn: r.levelNameEn,
              subjectName: r.subjectName,
              subjectNameEn: r.subjectNameEn,
              teacherName: r.teacherName,
              teacherNameEn: r.teacherNameEn,
              startTime: r.startTime,
              weekdays: r.weekdays,
            })
          : null;
      s = { group, title: r.title, branch: r.branch, rows: [], byStudent: new Map() };
      sections.set(key, s);
    }
    const d = s.byStudent.get(r.studentId) ?? {
      studentId: r.studentId,
      name: r.name,
      code: r.code,
      parentPhone: seesPhones ? r.parentPhone : null,
      state: r.deletedAt ? ("deleted" as const) : r.status === "active" ? ("active" as const) : ("inactive" as const),
      required: 0,
      paid: 0,
      remaining: 0,
    };
    d.required += r.amount;
    d.remaining += r.remaining;
    d.paid += r.amount - r.remaining;
    s.byStudent.set(r.studentId, d);
  }
  return [...sections.values()]
    .map(({ byStudent, ...s }) => ({ ...s, rows: [...byStudent.values()].filter((d) => d.remaining > 0) }))
    .filter((s) => s.rows.length > 0)
    .sort((a, b) => Number(a.group === null) - Number(b.group === null));
}

// ---- Income ----

export type IncomeGroupRow = {
  /** Null for one-off fees, all together. */
  groupId: string | null;
  group: GroupNameParts | null;
  teacherId: string | null;
  levelId: string | null;
  branch: Named;
  /** Piasters: money of the range that paid these fees. */
  collected: number;
  /** Piasters: still unpaid of the fees due in the range. */
  outstanding: number;
};

export type IncomeReport = {
  /** Money taken in the range; with a filter, only what paid matching fees. */
  received: number;
  /** The part of it that paid no fee yet, or was given back; 0 with a filter. */
  unspent: number;
  /** Money given back in the range; null with a filter (credit belongs to no group). */
  refunded: number | null;
  outstanding: number;
  /** One per day (`YYYY-MM-DD`) or month (`YYYY-MM`) that had money, oldest first. */
  byDate: { key: string; received: number; refunded: number }[];
  groups: IncomeGroupRow[];
};

/** Longer ranges than this are added up by month. */
const DAYS_BY_DAY = 62;

/** What came in and what is still missing (`financialReports.view`), by day or month and by group. */
export async function incomeReport(
  db: Db,
  actor: Actor,
  scope: CenterScope,
  q: DayRange & GroupFilter,
): Promise<IncomeReport> {
  requirePermission(actor, "financialReports.view");
  checkRange(q);
  const filtered = hasGroupFilter(q);
  const days = (Date.parse(q.to) - Date.parse(q.from)) / 86_400_000;
  // Written into the SQL, not sent as a parameter: SELECT and GROUP BY must be the same expression.
  const form = sql.raw(days < DAYS_BY_DAY ? "'YYYY-MM-DD'" : "'YYYY-MM'");
  const dayOf = (at: SQL) => sql<string>`to_char(${at} AT TIME ZONE 'Africa/Cairo', ${form})`;
  const paidDay = dayOf(sql`${payments.receivedAt}`);
  const refundDay = dayOf(sql`${refunds.refundedAt}`);

  const [byGroup, taken, back, open] = await Promise.all([
    db
      .select({
        groupId: groups.id,
        centerId: paymentAllocations.centerId,
        day: paidDay,
        amount: sum(sql`${paymentAllocations.amount}`),
      })
      .from(paymentAllocations)
      .innerJoin(payments, and(eq(payments.id, paymentAllocations.paymentId), eq(payments.centerId, paymentAllocations.centerId)))
      .innerJoin(charges, and(eq(charges.id, paymentAllocations.chargeId), eq(charges.centerId, paymentAllocations.centerId)))
      .leftJoin(enrollments, and(eq(enrollments.id, charges.enrollmentId), eq(enrollments.centerId, charges.centerId)))
      .leftJoin(groups, and(eq(groups.id, enrollments.groupId), eq(groups.centerId, enrollments.centerId)))
      .where(and(takenIn(scope, q), groupIs(q)))
      .groupBy(groups.id, paymentAllocations.centerId, paidDay),
    filtered
      ? []
      : db
          .select({ day: paidDay, amount: sum(sql`${payments.amount}`) })
          .from(payments)
          .where(takenIn(scope, q))
          .groupBy(paidDay),
    filtered
      ? []
      : db
          .select({ day: refundDay, amount: sum(sql`${refunds.amount}`) })
          .from(refunds)
          .where(
            and(
              centerFilter(refunds.centerId, scope),
              gte(refunds.refundedAt, cairoDayStart(q.from)),
              lt(refunds.refundedAt, cairoDayStart(nextDate(q.to))),
            ),
          )
          .groupBy(refundDay),
    db
      .select({ groupId: groups.id, centerId: charges.centerId, amount: sum(REMAINING) })
      .from(charges)
      .innerJoin(students, and(eq(students.id, charges.studentId), eq(students.centerId, charges.centerId)))
      .leftJoin(enrollments, and(eq(enrollments.id, charges.enrollmentId), eq(enrollments.centerId, charges.centerId)))
      .leftJoin(groups, and(eq(groups.id, enrollments.groupId), eq(groups.centerId, enrollments.centerId)))
      .where(
        and(
          centerFilter(charges.centerId, scope),
          isNull(charges.waivedAt),
          gte(charges.dueDate, q.from),
          lte(charges.dueDate, q.to),
          notHiddenStudent(),
          groupIs(q),
        ),
      )
      .groupBy(groups.id, charges.centerId),
  ]);

  // Money by group (one-off fees: one line for each branch).
  const lines = new Map<string, { groupId: string | null; centerId: string; collected: number; outstanding: number }>();
  const line = (r: { groupId: string | null; centerId: string }) => {
    const key = r.groupId ?? `one-off:${r.centerId}`;
    const found = lines.get(key) ?? { groupId: r.groupId, centerId: r.centerId, collected: 0, outstanding: 0 };
    lines.set(key, found);
    return found;
  };
  for (const r of byGroup) line(r).collected += r.amount;
  for (const r of open) line(r).outstanding += r.amount;

  const [named, branches] = await Promise.all([
    db
      .select({ id: groups.id, teacherId: groups.teacherId, levelId: groups.levelId, ...groupParts })
      .from(groups)
      .innerJoin(levels, and(eq(levels.id, groups.levelId), eq(levels.centerId, groups.centerId)))
      .innerJoin(subjects, and(eq(subjects.id, groups.subjectId), eq(subjects.centerId, groups.centerId)))
      .innerJoin(teachers, and(eq(teachers.id, groups.teacherId), eq(teachers.centerId, groups.centerId)))
      .where(centerFilter(groups.centerId, scope))
      .orderBy(asc(levels.sortOrder), asc(levels.name), asc(subjects.name), asc(groups.startTime), asc(groups.id)),
    db
      .select({ id: centers.id, name: centers.name, nameEn: centers.nameEn })
      .from(centers)
      .where(centerFilter(centers.id, scope))
      .orderBy(asc(centers.name)),
  ]);
  const branchOf = new Map(branches.map((b) => [b.id, { name: b.name, nameEn: b.nameEn }]));
  const has = (r: { collected: number; outstanding: number }) => r.collected > 0 || r.outstanding > 0;
  const rows: IncomeGroupRow[] = [
    ...named.flatMap((g) => {
      const r = lines.get(g.id);
      if (!r || !has(r)) return [];
      return [
        {
          groupId: g.id,
          group: toGroupParts(g),
          teacherId: g.teacherId,
          levelId: g.levelId,
          branch: branchOf.get(r.centerId)!,
          collected: r.collected,
          outstanding: r.outstanding,
        },
      ];
    }),
    ...branches.flatMap((b) => {
      const r = lines.get(`one-off:${b.id}`);
      if (!r || !has(r)) return [];
      return [
        {
          groupId: null,
          group: null,
          teacherId: null,
          levelId: null,
          branch: { name: b.name, nameEn: b.nameEn },
          collected: r.collected,
          outstanding: r.outstanding,
        },
      ];
    }),
  ];

  const dates = new Map<string, { received: number; refunded: number }>();
  const on = (key: string) => {
    const d = dates.get(key) ?? { received: 0, refunded: 0 };
    dates.set(key, d);
    return d;
  };
  for (const r of filtered ? byGroup : taken) on(r.day).received += r.amount;
  for (const r of back) on(r.day).refunded += r.amount;

  const toFees = rows.reduce((n, r) => n + r.collected, 0);
  const received = [...dates.values()].reduce((n, d) => n + d.received, 0);
  return {
    received,
    unspent: filtered ? 0 : Math.max(0, received - toFees),
    refunded: filtered ? null : back.reduce((n, r) => n + r.amount, 0),
    outstanding: rows.reduce((n, r) => n + r.outstanding, 0),
    byDate: [...dates].sort(([a], [b]) => (a < b ? -1 : 1)).map(([key, d]) => ({ key, ...d })),
    groups: rows,
  };
}

// ---- Absence ----

export type AbsenceRow = {
  studentId: string;
  name: string;
  code: string;
  /** Null without `students.view`. */
  parentPhone: string | null;
  groupId: string;
  group: GroupNameParts;
  branch: Named;
  present: number;
  late: number;
  absent: number;
  excused: number;
};

/** (Present + late) of the classes a student had to come to; excused ones count neither way. Null with none. */
export function attendanceRate(r: { present: number; late: number; absent: number }): number | null {
  const came = r.present + r.late;
  return came + r.absent === 0 ? null : came / (came + r.absent);
}

const marks = (status: string) =>
  sql<number>`COUNT(*) FILTER (WHERE ${attendance.status} = ${status})`.mapWith(Number);

/** The closed classes of the range, without guests and hidden students. */
const markedIn = (scope: CenterScope, r: DayRange): SQL =>
  and(
    centerFilter(attendance.centerId, scope),
    isNotNull(classSessions.closedAt),
    gte(classSessions.date, r.from),
    lte(classSessions.date, r.to),
    eq(attendance.guest, false),
    notHiddenStudent(),
  )!;

/**
 * Each student's attendance in each group over the range (`attendanceReports.view`), most
 * absences first; only those absent at least `min` times (0 lists everyone). Classes still open
 * don't count yet: their absences are written when they close.
 */
export async function absenceReport(
  db: Db,
  actor: Actor,
  scope: CenterScope,
  q: DayRange & GroupFilter & { min: number },
): Promise<AbsenceRow[]> {
  requirePermission(actor, "attendanceReports.view");
  checkRange(q);
  const absent = marks("absent");
  const rows = await db
    .select({
      studentId: students.id,
      name: students.fullName,
      code: students.code,
      parentPhone: parents.phone,
      groupId: groups.id,
      branchName: centers.name,
      branchNameEn: centers.nameEn,
      ...groupParts,
      present: marks("present"),
      late: marks("late"),
      absent,
      excused: marks("excused"),
    })
    .from(attendance)
    .innerJoin(classSessions, and(eq(classSessions.id, attendance.sessionId), eq(classSessions.centerId, attendance.centerId)))
    .innerJoin(students, and(eq(students.id, attendance.studentId), eq(students.centerId, attendance.centerId)))
    .innerJoin(parents, and(eq(parents.id, students.parentId), eq(parents.centerId, students.centerId)))
    .innerJoin(centers, eq(centers.id, attendance.centerId))
    .innerJoin(groups, and(eq(groups.id, classSessions.groupId), eq(groups.centerId, classSessions.centerId)))
    .innerJoin(levels, and(eq(levels.id, groups.levelId), eq(levels.centerId, groups.centerId)))
    .innerJoin(subjects, and(eq(subjects.id, groups.subjectId), eq(subjects.centerId, groups.centerId)))
    .innerJoin(teachers, and(eq(teachers.id, groups.teacherId), eq(teachers.centerId, groups.centerId)))
    .where(and(markedIn(scope, q), groupIs(q)))
    .groupBy(students.id, parents.id, groups.id, levels.id, subjects.id, teachers.id, centers.id)
    .having(sql`COUNT(*) FILTER (WHERE ${attendance.status} = 'absent') >= ${q.min}`)
    .orderBy(sql`COUNT(*) FILTER (WHERE ${attendance.status} = 'absent') DESC`, asc(students.fullName), asc(students.code), asc(groups.id));
  const seesPhones = can(actor, "students.view");
  return rows.map((r) => ({
    studentId: r.studentId,
    name: r.name,
    code: r.code,
    parentPhone: seesPhones ? r.parentPhone : null,
    groupId: r.groupId,
    group: toGroupParts(r),
    branch: { name: r.branchName, nameEn: r.branchNameEn },
    present: r.present,
    late: r.late,
    absent: r.absent,
    excused: r.excused,
  }));
}

// ---- Overview ----

export type BranchOverview = {
  branch: Named;
  students: number;
  groups: number;
  /** Piasters taken in the range. */
  received: number;
  /** Piasters owed now, whatever the range. */
  owed: number;
  present: number;
  late: number;
  absent: number;
};

/** Every branch side by side, whichever one the switcher shows; for roles that work in all of them. */
export async function overviewReport(db: Db, actor: Actor, q: DayRange, today: string): Promise<BranchOverview[]> {
  requirePermission(actor, "financialReports.view");
  requirePermission(actor, "attendanceReports.view");
  if (!isAllCentersRole(actor.role)) throw new ForbiddenError();
  checkRange(q);
  const scope = await resolveCenterScope(db, actor, "all");
  const n = sql<number>`COUNT(*)`.mapWith(Number);
  const [branches, st, gr, taken, owed, att] = await Promise.all([
    db
      .select({ id: centers.id, name: centers.name, nameEn: centers.nameEn })
      .from(centers)
      .where(centerFilter(centers.id, scope))
      .orderBy(asc(centers.name)),
    db
      .select({ id: students.centerId, n })
      .from(students)
      .where(and(centerFilter(students.centerId, scope), eq(students.status, "active"), visibleStudent()))
      .groupBy(students.centerId),
    db
      .select({ id: groups.centerId, n })
      .from(groups)
      .where(and(centerFilter(groups.centerId, scope), eq(groups.active, true)))
      .groupBy(groups.centerId),
    db
      .select({ id: payments.centerId, n: sum(sql`${payments.amount}`) })
      .from(payments)
      .where(takenIn(scope, q))
      .groupBy(payments.centerId),
    owesByCenter(db, scope, today),
    db
      .select({ id: attendance.centerId, present: marks("present"), late: marks("late"), absent: marks("absent") })
      .from(attendance)
      .innerJoin(classSessions, and(eq(classSessions.id, attendance.sessionId), eq(classSessions.centerId, attendance.centerId)))
      .innerJoin(students, and(eq(students.id, attendance.studentId), eq(students.centerId, attendance.centerId)))
      .where(markedIn(scope, q))
      .groupBy(attendance.centerId),
  ]);
  const at = (list: { id: string; n: number }[], id: string) => list.find((x) => x.id === id)?.n ?? 0;
  return branches.map((b) => {
    const a = att.find((x) => x.id === b.id);
    return {
      branch: { name: b.name, nameEn: b.nameEn },
      students: at(st, b.id),
      groups: at(gr, b.id),
      received: at(taken, b.id),
      owed: owed.get(b.id) ?? 0,
      present: a?.present ?? 0,
      late: a?.late ?? 0,
      absent: a?.absent ?? 0,
    };
  });
}
