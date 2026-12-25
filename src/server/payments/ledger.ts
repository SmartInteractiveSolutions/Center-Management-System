import { and, asc, eq, inArray, isNull, sql, type SQL } from "drizzle-orm";
import {
  centers,
  charges,
  enrollments,
  groups,
  levels,
  paymentAllocations,
  paymentRequirements,
  payments,
  students,
  subjects,
  teachers,
  type ChargeKind,
} from "@/db/schema";
import type { Executor } from "@/db/types";
import { NotFoundError } from "@/lib/errors";
import { groupDisplayName } from "@/lib/group-name";
import { isUuid } from "@/lib/uuid";
import { centerFilter, type CenterScope } from "../scope";
import { toGroupParts } from "../students/enrollments";
import { notHiddenStudent } from "../students/visible";

// The ledger's sums (spec 2026-12-14-payments-design §5.2), defined once here in SQL and used
// by every screen, and the credit rule (§5.3). Every sum counts only non-voided payments: a
// cancelled receipt keeps its allocation rows, which simply stop counting. No permission
// checks here: services check, then call these with the branch they resolved.

export type ChargeLabel = {
  /** `YYYY-MM` for a monthly fee. */
  period: string | null;
  /** The group, named as the other screens name it (Arabic), for a monthly fee. */
  groupName: string | null;
  /** The requirement's title, for a one-off charge. */
  title: string | null;
};

export type ChargeStatus = "paid" | "partial" | "open" | "waived";

export type ChargeRow = {
  id: string;
  kind: ChargeKind;
  label: ChargeLabel;
  /** Piasters. */
  amount: number;
  paid: number;
  remaining: number;
  /** `YYYY-MM-DD` */
  dueDate: string;
  status: ChargeStatus;
  /** `dueDate ≤ today`. */
  due: boolean;
  /** ISO timestamp. */
  createdAt: string;
  /** Why it was forgiven (typed, or the automatic reason); null when it wasn't, or the reader may not see it. */
  waiveReason: string | null;
};

export type StudentLedger = {
  /** Oldest due date first, then oldest created. */
  charges: ChargeRow[];
  credit: number;
  dueNow: number;
  /** «عليه»: max(0, dueNow − credit). */
  owes: number;
};

// ---- The sums, as SQL ----
// Table aliases inside the subqueries (pa, p, r, c) never clash with an outer query's tables.

/** Σ allocations of a charge from non-voided payments; `charge` is the outer table or alias name. */
export function paidOf(charge: string): SQL {
  const c = sql.raw(charge);
  return sql`(SELECT COALESCE(SUM(pa.amount), 0) FROM payment_allocations pa
    JOIN payments p ON p.id = pa.payment_id AND p.center_id = pa.center_id AND p.voided_at IS NULL
    WHERE pa.charge_id = ${c}.id AND pa.center_id = ${c}.center_id)`;
}

/** credit = Σ non-voided payments − Σ their allocations − Σ refunds, of one student. */
function creditOf(studentId: SQL, centerId: SQL): SQL {
  return sql`((SELECT COALESCE(SUM(p.amount), 0) FROM payments p
      WHERE p.student_id = ${studentId} AND p.center_id = ${centerId} AND p.voided_at IS NULL)
    - (SELECT COALESCE(SUM(pa.amount), 0) FROM payment_allocations pa
      JOIN payments p ON p.id = pa.payment_id AND p.center_id = pa.center_id
      WHERE p.student_id = ${studentId} AND p.center_id = ${centerId} AND p.voided_at IS NULL)
    - (SELECT COALESCE(SUM(r.amount), 0) FROM refunds r
      WHERE r.student_id = ${studentId} AND r.center_id = ${centerId}))`;
}

/** dueNow = Σ remaining of the open, not waived charges due on or before `today`, of one student. */
function dueNowOf(studentId: SQL, centerId: SQL, today: string): SQL {
  return sql`(SELECT COALESCE(SUM(GREATEST(c.amount - ${paidOf("c")}, 0)), 0) FROM charges c
    WHERE c.student_id = ${studentId} AND c.center_id = ${centerId}
      AND c.waived_at IS NULL AND c.due_date <= ${today}::date)`;
}

/** owes = max(0, dueNow − credit). */
function owesOf(studentId: SQL, centerId: SQL, today: string): SQL {
  return sql`GREATEST(0, ${dueNowOf(studentId, centerId, today)} - ${creditOf(studentId, centerId)})`;
}

const param = (v: string) => sql`${v}::uuid`;
const STUDENT_ROW = { id: sql.raw("students.id"), centerId: sql.raw("students.center_id") };

export function statusOf(waived: boolean, amount: number, paid: number): ChargeStatus {
  if (waived) return "waived";
  if (amount - paid <= 0) return "paid";
  return paid > 0 ? "partial" : "open";
}

// ---- Reads ----

/**
 * The columns a charge's label is made of, read through the same left joins as `readLedger`
 * (enrolment, group, level, subject, teacher, requirement): a one-off charge has no group.
 */
export const chargeLabelColumns = {
  period: charges.period,
  title: paymentRequirements.title,
  levelName: levels.name,
  levelNameEn: levels.nameEn,
  subjectName: subjects.name,
  subjectNameEn: subjects.nameEn,
  teacherName: teachers.name,
  teacherNameEn: teachers.nameEn,
  startTime: groups.startTime,
  weekdays: groups.weekdays,
};

type LabelParts = {
  period: string | null;
  title: string | null;
  levelName: string | null;
  levelNameEn: string | null;
  subjectName: string | null;
  subjectNameEn: string | null;
  teacherName: string | null;
  teacherNameEn: string | null;
  startTime: string | null;
  weekdays: number[] | null;
};

/** A charge's label from `chargeLabelColumns`: the group is named as the other screens name it (Arabic). */
export function chargeLabel(r: LabelParts): ChargeLabel {
  const groupName =
    r.levelName !== null && r.subjectName !== null && r.teacherName !== null && r.startTime !== null && r.weekdays !== null
      ? groupDisplayName(
          toGroupParts({
            levelName: r.levelName,
            levelNameEn: r.levelNameEn,
            subjectName: r.subjectName,
            subjectNameEn: r.subjectNameEn,
            teacherName: r.teacherName,
            teacherNameEn: r.teacherNameEn,
            startTime: r.startTime,
            weekdays: r.weekdays,
          }),
          "ar",
        )
      : null;
  return { period: r.period, groupName, title: r.title };
}

/**
 * Holds the branch's row `FOR KEY SHARE` until the transaction ends; take it before any student.
 * Every row written for a branch needs that hold anyway (the `center_id` foreign key). A new-term
 * clean-up locks the branch and then its students, so asking for the branch only after locking a
 * student could deadlock with it.
 */
export async function holdBranch(ex: Executor, centerId: string): Promise<void> {
  const [row] = await ex.select({ id: centers.id }).from(centers).where(eq(centers.id, centerId)).for("key share");
  if (!row) throw new NotFoundError();
}

/**
 * Holds the branch (`holdBranch`), then locks the student row `FOR UPDATE`: every money write for
 * a student starts here, so two desks (or a double click) can't spend the same credit twice or
 * over-pay a fee. Not found when the student isn't in the branch. Deleted and hidden students
 * are returned (flagged):
 * the caller decides.
 */
export async function lockStudent(
  ex: Executor,
  centerId: string,
  studentId: string,
): Promise<{ id: string; status: string; deletedAt: Date | null; hidden: boolean }> {
  if (!isUuid(studentId) || !isUuid(centerId)) throw new NotFoundError();
  await holdBranch(ex, centerId);
  const [row] = await ex
    .select({
      id: students.id,
      status: students.status,
      deletedAt: students.deletedAt,
      cleanupId: students.cleanupId,
    })
    .from(students)
    .where(and(eq(students.id, studentId), eq(students.centerId, centerId)))
    .for("update");
  if (!row) throw new NotFoundError();
  return { id: row.id, status: row.status, deletedAt: row.deletedAt, hidden: row.cleanupId !== null };
}

/** A student's charges with their sums, credit, dueNow and owes. No permission check. */
export async function readLedger(
  ex: Executor,
  centerId: string,
  studentId: string,
  today: string,
): Promise<StudentLedger> {
  if (!isUuid(studentId) || !isUuid(centerId)) return { charges: [], credit: 0, dueNow: 0, owes: 0 };
  // One after the other: `ex` may be a transaction, which runs one query at a time.
  const rows = await ex
    .select({
      id: charges.id,
      kind: charges.kind,
      amount: charges.amount,
      dueDate: charges.dueDate,
      waived: sql<boolean>`${charges.waivedAt} IS NOT NULL`,
      createdAt: charges.createdAt,
      waiveReason: charges.waiveReason,
      paid: sql<number>`${paidOf("charges")}`.mapWith(Number),
      ...chargeLabelColumns,
    })
    .from(charges)
    .leftJoin(enrollments, and(eq(enrollments.id, charges.enrollmentId), eq(enrollments.centerId, charges.centerId)))
    .leftJoin(groups, and(eq(groups.id, enrollments.groupId), eq(groups.centerId, enrollments.centerId)))
    .leftJoin(levels, and(eq(levels.id, groups.levelId), eq(levels.centerId, groups.centerId)))
    .leftJoin(subjects, and(eq(subjects.id, groups.subjectId), eq(subjects.centerId, groups.centerId)))
    .leftJoin(teachers, and(eq(teachers.id, groups.teacherId), eq(teachers.centerId, groups.centerId)))
    .leftJoin(
      paymentRequirements,
      and(eq(paymentRequirements.id, charges.requirementId), eq(paymentRequirements.centerId, charges.centerId)),
    )
    .where(and(eq(charges.studentId, studentId), eq(charges.centerId, centerId)))
    .orderBy(asc(charges.dueDate), asc(charges.createdAt), asc(charges.id));
  const [totals] = await ex
    .select({
      credit: sql<number>`${creditOf(param(studentId), param(centerId))}`.mapWith(Number),
      dueNow: sql<number>`${dueNowOf(param(studentId), param(centerId), today)}`.mapWith(Number),
    })
    .from(sql`(SELECT 1) AS one`);

  const list: ChargeRow[] = rows.map((r) => {
    const remaining = r.waived ? 0 : Math.max(0, r.amount - r.paid);
    return {
      id: r.id,
      kind: r.kind,
      label: chargeLabel(r),
      amount: r.amount,
      paid: r.paid,
      remaining,
      dueDate: r.dueDate,
      status: statusOf(r.waived, r.amount, r.paid),
      due: r.dueDate <= today,
      createdAt: r.createdAt.toISOString(),
      waiveReason: r.waiveReason,
    };
  });
  const credit = totals?.credit ?? 0;
  const dueNow = totals?.dueNow ?? 0;
  return { charges: list, credit, dueNow, owes: Math.max(0, dueNow - credit) };
}

/**
 * «عليه» of many students of one branch, in one query. Students owing 0, other branches'
 * students and malformed ids are absent from the map.
 */
export async function owesByStudent(
  ex: Executor,
  centerId: string,
  studentIds: string[],
  today: string,
): Promise<Map<string, number>> {
  const ids = [...new Set(studentIds.filter((id) => isUuid(id)))];
  const result = new Map<string, number>();
  if (ids.length === 0 || !isUuid(centerId)) return result;
  const rows = await ex
    .select({
      id: students.id,
      owes: sql<number>`${owesOf(STUDENT_ROW.id, STUDENT_ROW.centerId, today)}`.mapWith(Number),
    })
    .from(students)
    .where(and(inArray(students.id, ids), eq(students.centerId, centerId)));
  for (const r of rows) if (r.owes > 0) result.set(r.id, r.owes);
  return result;
}

/** Which of `studentIds` (one branch's) have credit, in id order, in one query. */
export async function studentsWithCredit(ex: Executor, centerId: string, studentIds: string[]): Promise<string[]> {
  if (studentIds.length === 0) return [];
  const rows = await ex
    .select({ id: students.id })
    .from(students)
    .where(
      and(
        inArray(students.id, studentIds),
        eq(students.centerId, centerId),
        sql`${creditOf(STUDENT_ROW.id, STUDENT_ROW.centerId)} > 0`,
      ),
    )
    .orderBy(asc(students.id));
  return rows.map((r) => r.id);
}

/**
 * «عليه» and «رصيد» of every student of a branch not hidden by a clean-up (inactive and deleted
 * ones too: what a new-term clean-up would hide), in one query. Students with neither are absent.
 */
export async function branchBalances(
  ex: Executor,
  centerId: string,
  today: string,
): Promise<Map<string, { owes: number; credit: number }>> {
  const result = new Map<string, { owes: number; credit: number }>();
  if (!isUuid(centerId)) return result;
  const rows = await ex
    .select({
      id: students.id,
      owes: sql<number>`${owesOf(STUDENT_ROW.id, STUDENT_ROW.centerId, today)}`.mapWith(Number),
      credit: sql<number>`${creditOf(STUDENT_ROW.id, STUDENT_ROW.centerId)}`.mapWith(Number),
    })
    .from(students)
    .where(and(eq(students.centerId, centerId), notHiddenStudent()));
  for (const { id, owes, credit } of rows) if (owes > 0 || credit > 0) result.set(id, { owes, credit });
  return result;
}

/** «عليه» of every student of the scope's branches not hidden by a clean-up, added up. */
export async function scopeOwes(ex: Executor, scope: CenterScope, today: string): Promise<number> {
  const [row] = await ex
    .select({
      total: sql<number>`COALESCE(SUM(${owesOf(STUDENT_ROW.id, STUDENT_ROW.centerId, today)}), 0)`.mapWith(Number),
    })
    .from(students)
    .where(and(centerFilter(students.centerId, scope), notHiddenStudent()));
  return row?.total ?? 0;
}

/** The same, branch by branch; a branch with no students is absent. */
export async function owesByCenter(ex: Executor, scope: CenterScope, today: string): Promise<Map<string, number>> {
  const rows = await ex
    .select({
      id: students.centerId,
      total: sql<number>`COALESCE(SUM(${owesOf(STUDENT_ROW.id, STUDENT_ROW.centerId, today)}), 0)`.mapWith(Number),
    })
    .from(students)
    .where(and(centerFilter(students.centerId, scope), notHiddenStudent()))
    .groupBy(students.centerId);
  return new Map(rows.map((r) => [r.id, r.total]));
}

// ---- Credit ----

/**
 * Spends the student's credit on their open charges (§5.3): oldest due date first (then
 * oldest created), taking money from their non-voided payments that still have unallocated
 * money, oldest payment first, and never more than `credit` in total. Refunded money is never
 * spent again: refunds count against the oldest payments' unallocated money first, so a payment
 * whose cash went back pays nothing more, and one that came later can still be cancelled. The
 * caller holds the student's lock (`lockStudent`) in the same transaction. Allocation
 * rows are only ever inserted here (never updated), with `on_receipt`
 * false: a payment that already paid part of a charge gets a second row for it, and the
 * receipt, which prints only its `on_receipt` rows, never changes. Returns the amount allocated.
 */
export async function applyCredit(ex: Executor, centerId: string, studentId: string): Promise<number> {
  const s = param(studentId);
  const c = param(centerId);
  const [totals] = await ex
    .select({ credit: sql<number>`${creditOf(s, c)}`.mapWith(Number) })
    .from(sql`(SELECT 1) AS one`);
  let budget = totals?.credit ?? 0;
  if (budget <= 0) return 0;

  const open = await ex
    .select({
      id: charges.id,
      remaining: sql<number>`${charges.amount} - ${paidOf("charges")}`.mapWith(Number),
    })
    .from(charges)
    .where(
      and(
        eq(charges.studentId, studentId),
        eq(charges.centerId, centerId),
        isNull(charges.waivedAt),
        sql`${charges.amount} > ${paidOf("charges")}`,
      ),
    )
    .orderBy(asc(charges.dueDate), asc(charges.createdAt), asc(charges.id));
  if (open.length === 0) return 0;

  const sources = await ex
    .select({
      id: payments.id,
      free: sql<number>`${payments.amount} - (SELECT COALESCE(SUM(pa.amount), 0) FROM payment_allocations pa
        WHERE pa.payment_id = payments.id AND pa.center_id = payments.center_id)`.mapWith(Number),
    })
    .from(payments)
    .where(and(eq(payments.studentId, studentId), eq(payments.centerId, centerId), isNull(payments.voidedAt)))
    .orderBy(asc(payments.receivedAt), asc(payments.receiptNo));
  // What the payments have free beyond the credit is what was refunded.
  let refunded = sources.reduce((sum, src) => sum + src.free, 0) - budget;
  for (const src of sources) {
    const back = Math.min(src.free, refunded);
    src.free -= back;
    refunded -= back;
  }

  const rows: { centerId: string; paymentId: string; chargeId: string; amount: number; onReceipt: boolean }[] = [];
  let si = 0;
  for (const charge of open) {
    let need = Math.min(charge.remaining, budget);
    while (need > 0 && si < sources.length) {
      const src = sources[si];
      if (src.free <= 0) {
        si++;
        continue;
      }
      const take = Math.min(need, src.free);
      rows.push({ centerId, paymentId: src.id, chargeId: charge.id, amount: take, onReceipt: false });
      src.free -= take;
      need -= take;
      budget -= take;
    }
    if (budget <= 0 || si >= sources.length) break;
  }
  if (rows.length === 0) return 0;

  await ex.insert(paymentAllocations).values(rows);
  return rows.reduce((sum, r) => sum + r.amount, 0);
}
