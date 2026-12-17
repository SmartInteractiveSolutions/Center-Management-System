import { and, asc, desc, eq, gte, lt, or, sql, type SQL } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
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
  user,
} from "@/db/schema";
import type { Db } from "@/db/types";
import { cairoDayStart } from "@/lib/cairo-today";
import { toWesternDigits } from "@/lib/digits";
import { NotFoundError, ValidationError } from "@/lib/errors";
import { requirePermission } from "@/lib/permissions";
import type { Actor } from "../actor";
import { centerFilter, isUuid, type CenterScope } from "../scope";
import { branchPhones } from "../students/cards";
import { isIsoDate } from "../students/enrollments";
import { nameMatches } from "../students/name-search";
import { codeMatches } from "../students/student-reads";
import { chargeLabel, chargeLabelColumns, type ChargeLabel } from "./ledger";

// The receipt slip and the «المدفوعات» page's list (spec 2026-12-14-payments-design §5.6, §5.9).
// Both read `payments.view`, filtered to the scope ("All branches" reads every branch). The
// receipts of a student hidden by a clean-up stay, so a day's total never changes, until the purge
// erases them (§5.10): reading and reprinting only, nothing here leads to a change.
// The slip prints what was decided when the money was taken: the payment's `on_receipt`
// allocations and its `owes_after` / `credit_after` snapshots, so a reprint is the same slip
// even after credit was spent later.

export type ReceiptView = {
  paymentId: string;
  receiptNo: number;
  branchName: string;
  branchNameEn: string | null;
  branchPhones: string[];
  /** ISO timestamp. */
  receivedAt: string;
  student: { name: string; code: string };
  /** Piasters, one line per fee this payment paid when it was taken. */
  lines: { label: ChargeLabel; amount: number }[];
  /** What went to credit: amount − Σ lines. */
  toCredit: number;
  amount: number;
  owesAfter: number;
  creditAfter: number;
  /** The staff member's display name; null once their account is gone. */
  receivedBy: string | null;
  note: string | null;
  voided: null | { at: string; by: string | null; reason: string };
};

export type ReceiptListRow = {
  paymentId: string;
  receiptNo: number;
  receivedAt: string;
  studentName: string;
  studentCode: string;
  amount: number;
  receivedBy: string | null;
  voided: boolean;
  branchName: string;
  branchNameEn: string | null;
};

/** The most rows the list shows; the total still counts every match. */
export const RECEIPTS_LIMIT = 500;

const receiver = alias(user, "receiver");
const voider = alias(user, "voider");

/** One receipt as the slip prints it (`payments.view`); another branch's or a malformed id is not found. */
export async function getReceipt(db: Db, actor: Actor, scope: CenterScope, paymentId: string): Promise<ReceiptView> {
  requirePermission(actor, "payments.view");
  if (!isUuid(paymentId)) throw new NotFoundError();
  const [p] = await db
    .select({
      id: payments.id,
      centerId: payments.centerId,
      receiptNo: payments.receiptNo,
      amount: payments.amount,
      receivedAt: payments.receivedAt,
      note: payments.note,
      owesAfter: payments.owesAfter,
      creditAfter: payments.creditAfter,
      voidedAt: payments.voidedAt,
      voidReason: payments.voidReason,
      receivedBy: receiver.name,
      voidedBy: voider.name,
      studentName: students.fullName,
      studentCode: students.code,
      branchName: centers.name,
      branchNameEn: centers.nameEn,
      phones: centers.phones,
    })
    .from(payments)
    .innerJoin(students, and(eq(students.id, payments.studentId), eq(students.centerId, payments.centerId)))
    .innerJoin(centers, eq(centers.id, payments.centerId))
    .leftJoin(receiver, eq(receiver.id, payments.receivedBy))
    .leftJoin(voider, eq(voider.id, payments.voidedBy))
    .where(and(eq(payments.id, paymentId), centerFilter(payments.centerId, scope)));
  if (!p) throw new NotFoundError();

  const rows = await db
    .select({ amount: paymentAllocations.amount, ...chargeLabelColumns })
    .from(paymentAllocations)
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
    .where(
      and(
        eq(paymentAllocations.paymentId, p.id),
        eq(paymentAllocations.centerId, p.centerId),
        eq(paymentAllocations.onReceipt, true),
      ),
    )
    // The order the money was spent in: oldest due date first, then oldest created.
    .orderBy(asc(charges.dueDate), asc(charges.createdAt), asc(charges.id));

  const lines = rows.map((r) => ({ label: chargeLabel(r), amount: r.amount }));
  const onLines = lines.reduce((sum, l) => sum + l.amount, 0);
  return {
    paymentId: p.id,
    receiptNo: p.receiptNo,
    branchName: p.branchName,
    branchNameEn: p.branchNameEn,
    branchPhones: branchPhones(p.phones),
    receivedAt: p.receivedAt.toISOString(),
    student: { name: p.studentName, code: p.studentCode },
    lines,
    toCredit: Math.max(0, p.amount - onLines),
    amount: p.amount,
    owesAfter: p.owesAfter,
    creditAfter: p.creditAfter,
    receivedBy: p.receivedBy,
    note: p.note,
    voided:
      p.voidedAt === null
        ? null
        : { at: p.voidedAt.toISOString(), by: p.voidedBy, reason: p.voidReason ?? "" },
  };
}

/** A receipt number typed as digits (Arabic digits too); at most 9 digits, so it fits the column. */
function receiptNoOf(q: string): number | null {
  const s = toWesternDigits(q).trim();
  return /^\d{1,9}$/.test(s) ? Number(s) : null;
}

/**
 * The scope's receipts taken from Cairo day `from` to Cairo day `to`, both included
 * (`payments.view`), newest first, at most `RECEIPTS_LIMIT`. `search` matches the student's
 * name (Arabic folded) or ID / card code; digits alone also match a receipt number exactly.
 * `total` is the sum of every matching receipt that isn't cancelled, beyond the cap too.
 */
export async function listReceipts(
  db: Db,
  actor: Actor,
  scope: CenterScope,
  q: { from: string; to: string; search?: string },
): Promise<{ rows: ReceiptListRow[]; total: number }> {
  requirePermission(actor, "payments.view");
  if (!isIsoDate(q.from) || !isIsoDate(q.to)) throw new ValidationError("invalidDate");
  const start = cairoDayStart(q.from);
  const end = cairoDayStart(nextDay(q.to));

  const conds: SQL[] = [
    centerFilter(payments.centerId, scope),
    gte(payments.receivedAt, start),
    lt(payments.receivedAt, end),
  ];
  const search = q.search?.trim().slice(0, 80);
  if (search) {
    const no = receiptNoOf(search);
    const matches = [
      no === null ? null : eq(payments.receiptNo, no),
      nameMatches(students.fullName, search),
      codeMatches(search),
    ].filter((m): m is SQL => m !== null);
    conds.push(matches.length ? or(...matches)! : sql`false`);
  }
  const where = and(...conds);

  const rows = await db
    .select({
      paymentId: payments.id,
      receiptNo: payments.receiptNo,
      receivedAt: payments.receivedAt,
      studentName: students.fullName,
      studentCode: students.code,
      amount: payments.amount,
      receivedBy: receiver.name,
      voidedAt: payments.voidedAt,
      branchName: centers.name,
      branchNameEn: centers.nameEn,
    })
    .from(payments)
    .innerJoin(students, and(eq(students.id, payments.studentId), eq(students.centerId, payments.centerId)))
    .innerJoin(centers, eq(centers.id, payments.centerId))
    .leftJoin(receiver, eq(receiver.id, payments.receivedBy))
    .where(where)
    .orderBy(desc(payments.receivedAt), desc(payments.receiptNo), asc(payments.id))
    .limit(RECEIPTS_LIMIT);

  const [sum] = await db
    .select({
      total: sql<number>`COALESCE(SUM(${payments.amount}) FILTER (WHERE ${payments.voidedAt} IS NULL), 0)`.mapWith(Number),
    })
    .from(payments)
    .innerJoin(students, and(eq(students.id, payments.studentId), eq(students.centerId, payments.centerId)))
    .where(where);

  return {
    rows: rows.map((r) => ({
      paymentId: r.paymentId,
      receiptNo: r.receiptNo,
      receivedAt: r.receivedAt.toISOString(),
      studentName: r.studentName,
      studentCode: r.studentCode,
      amount: r.amount,
      receivedBy: r.receivedBy,
      voided: r.voidedAt !== null,
      branchName: r.branchName,
      branchNameEn: r.branchNameEn,
    })),
    total: sum?.total ?? 0,
  };
}

/** The calendar day after `YYYY-MM-DD`. */
function nextDay(date: string): string {
  const [y, m, d] = date.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d + 1)).toISOString().slice(0, 10);
}
