import { and, desc, eq } from "drizzle-orm";
import { payments, refunds, students, user } from "@/db/schema";
import type { Db, Executor } from "@/db/types";
import { cairoDate } from "@/lib/cairo-today";
import { NotFoundError } from "@/lib/errors";
import { periodOf } from "@/lib/payments/period";
import { requirePermission } from "@/lib/permissions";
import type { Actor } from "../actor";
import { centerFilter, isUuid, type CenterScope } from "../scope";
import { notHiddenStudent } from "../students/visible";
import { lockStudent, readLedger, type StudentLedger } from "./ledger";
import { ensureMonthlyCharges } from "./monthly";

// The student profile's «المدفوعات» tab (spec 2026-12-14-payments-design §5.9): the ledger, the
// receipts (cancelled ones too) and the refunds, all newest first.

export type StudentMoney = {
  /** Charges newest first (the ledger itself is oldest first). */
  ledger: StudentLedger;
  receipts: {
    paymentId: string;
    receiptNo: number;
    /** ISO timestamp. */
    receivedAt: string;
    /** Piasters. */
    amount: number;
    /** The staff member's display name; null once their account is gone. */
    receivedBy: string | null;
    voided: boolean;
  }[];
  refunds: { amount: number; reason: string; at: string; by: string | null }[];
};

/**
 * One student's money (`payments.view`). In a one-branch scope this month's fees are created
 * first (idempotent, §5.4) under the student's lock, so the list is complete; "All branches"
 * only reads. A deleted student's money still shows, as their profile does; a student hidden
 * by a clean-up or outside the scope is not found.
 */
export async function studentMoney(
  db: Db,
  actor: Actor,
  scope: CenterScope,
  studentId: string,
  now: Date = new Date(),
): Promise<StudentMoney> {
  requirePermission(actor, "payments.view");
  if (!isUuid(studentId)) throw new NotFoundError();
  const today = cairoDate(now);
  return db.transaction(async (tx) => {
    let centerId: string;
    if (scope.kind === "one") {
      centerId = scope.centerId;
      if ((await lockStudent(tx, centerId, studentId)).hidden) throw new NotFoundError();
      await ensureMonthlyCharges(tx, { period: periodOf(today), centerId, studentId });
    } else {
      const [s] = await tx
        .select({ centerId: students.centerId })
        .from(students)
        .where(and(eq(students.id, studentId), centerFilter(students.centerId, scope), notHiddenStudent()));
      if (!s) throw new NotFoundError();
      centerId = s.centerId;
    }
    return readMoney(tx, centerId, studentId, today);
  });
}

async function readMoney(ex: Executor, centerId: string, studentId: string, today: string): Promise<StudentMoney> {
  // One after the other: a transaction runs one query at a time.
  const ledger = await readLedger(ex, centerId, studentId, today);
  const receipts = await ex
    .select({
      paymentId: payments.id,
      receiptNo: payments.receiptNo,
      receivedAt: payments.receivedAt,
      amount: payments.amount,
      receivedBy: user.name,
      voidedAt: payments.voidedAt,
    })
    .from(payments)
    .leftJoin(user, eq(user.id, payments.receivedBy))
    .where(and(eq(payments.studentId, studentId), eq(payments.centerId, centerId)))
    .orderBy(desc(payments.receivedAt), desc(payments.receiptNo));
  const given = await ex
    .select({ amount: refunds.amount, reason: refunds.reason, at: refunds.refundedAt, by: user.name })
    .from(refunds)
    .leftJoin(user, eq(user.id, refunds.refundedBy))
    .where(and(eq(refunds.studentId, studentId), eq(refunds.centerId, centerId)))
    .orderBy(desc(refunds.refundedAt), desc(refunds.id));
  return {
    ledger: { ...ledger, charges: ledger.charges.toReversed() },
    receipts: receipts.map(({ voidedAt, receivedAt, ...r }) => ({
      ...r,
      receivedAt: receivedAt.toISOString(),
      voided: voidedAt !== null,
    })),
    refunds: given.map((r) => ({ ...r, at: r.at.toISOString() })),
  };
}
