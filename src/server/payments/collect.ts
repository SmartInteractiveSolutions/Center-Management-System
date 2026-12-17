import { and, asc, eq, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import { charges, enrollments, groups, levels, paymentAllocations, payments, students, subjects, teachers } from "@/db/schema";
import type { Db, Executor } from "@/db/types";
import { cairoDate } from "@/lib/cairo-today";
import { NotFoundError, ValidationError } from "@/lib/errors";
import { groupDisplayName } from "@/lib/group-name";
import { periodOf } from "@/lib/payments/period";
import { can, requirePermission } from "@/lib/permissions";
import { recordActivity } from "../activity";
import type { Actor } from "../actor";
import { cardRefusal, type Refusal } from "../attendance/marks";
import { isUuid, requireWriteCenter, type CenterScope } from "../scope";
import { readCardInBranch } from "../students/cards";
import { groupParts, toGroupParts } from "../students/enrollments";
import { parseInput } from "../validate";
import { lockStudent, paidOf, readLedger, type StudentLedger } from "./ledger";
import { ensureMonthlyCharges } from "./monthly";
import { offersFor, type RequirementOffer } from "./requirements";

// «تحصيل الدفع» (spec 2026-12-14-payments-design §5.5). Taking money is one transaction that
// starts with the student's lock: the next receipt number, the payment, its allocations
// (default: every open fee oldest first, due or not; ticked: the ticked fees oldest first),
// the rest kept as credit, the `owes_after`/`credit_after` snapshots, the activity line.
// Credit is not re-applied here (§5.3): this payment's money already went where it should.

/** The largest amount the money parser accepts (9,999,999.99 pounds), in piasters. */
export const AMOUNT_MAX = 999_999_999;

/** Piasters: a whole number from 1 to `AMOUNT_MAX`. */
export const amountSchema = z
  .number("invalidAmount")
  .int("invalidAmount")
  .min(1, "invalidAmount")
  .max(AMOUNT_MAX, "invalidAmount");

const NOTE_MAX = 200;

const collectSchema = z.object({
  amount: amountSchema,
  chargeIds: z.array(z.string("chargeNotOpen"), "chargeNotOpen").optional(),
  note: z
    .string("invalid")
    .trim()
    .max(NOTE_MAX, "tooLong")
    .optional()
    .nullable()
    .transform((v) => (v ? v : null)),
});

export type CollectContext = {
  student: { id: string; name: string; code: string; active: boolean; groups: string[] };
  ledger: StudentLedger;
  /** Σ the current fee (override, else the group's) of the student's open enrolments, piasters. */
  monthlyFees: number;
  /** Σ remaining of this period's monthly charges, piasters. */
  thisMonthRemaining: number;
  /** Optional requirements for the student that they aren't ticked into («ضيف», §5.8). */
  offers: RequirementOffer[];
};

/**
 * The branch's next receipt number: 1, 2, 3… never reused. One upsert, so the counter row is
 * locked until the transaction ends: two desks queue up, and a rolled-back collect gives its
 * number back. Run it inside the collect transaction, after the student lock.
 */
export async function nextReceiptNo(ex: Executor, centerId: string): Promise<number> {
  const { rows } = (await ex.execute(sql`
    INSERT INTO receipt_counters (center_id, last_no) VALUES (${centerId}::uuid, 1)
    ON CONFLICT (center_id) DO UPDATE SET last_no = receipt_counters.last_no + 1
    RETURNING last_no
  `)) as unknown as { rows: { last_no: number | string }[] };
  return Number(rows[0].last_no);
}

/**
 * Locks the student for a money write that refuses deleted and hidden students (collect and
 * its screen): not found when absent from the branch, deleted or hidden by a clean-up.
 */
async function lockPayingStudent(ex: Executor, centerId: string, studentId: string) {
  const s = await lockStudent(ex, centerId, studentId);
  if (s.deletedAt !== null || s.hidden) throw new NotFoundError();
  return s;
}

/** What a card scanned at the collect screen leads to: the student, or why not. */
export type CollectFind = { kind: "found"; studentId: string } | Refusal;

/**
 * Reads a scanned or typed card in the branch for the collect screen (`payments.add`, one
 * branch). A student's active card finds them, an inactive student too (debts outlive the
 * enrolment); every other card is refused for the attendance scan's reasons (a lost card names
 * the card that replaced it; a deleted student's card says so; a hidden one reads as a term card).
 */
export async function findStudentForCollect(
  db: Db,
  actor: Actor,
  scope: CenterScope,
  raw: unknown,
): Promise<CollectFind> {
  requirePermission(actor, "payments.add");
  const centerId = requireWriteCenter(scope);
  const card = await readCardInBranch(db, centerId, raw);
  if (card.kind === "active" && !card.deleted) return { kind: "found", studentId: card.studentId };
  return cardRefusal(card);
}

/**
 * What the collect screen shows for one student (`payments.add`, one branch). This month's
 * fees are created first (idempotent, §5.4), under the student's lock, so the list is complete.
 * Another branch's, a deleted or a hidden student is not found. Why a fee was forgiven is left out
 * (null) unless the actor may see payments (`payments.view`); the screen doesn't show it.
 */
export async function collectContext(
  db: Db,
  actor: Actor,
  scope: CenterScope,
  studentId: string,
  now: Date = new Date(),
): Promise<CollectContext> {
  requirePermission(actor, "payments.add");
  const centerId = requireWriteCenter(scope);
  if (!isUuid(studentId)) throw new NotFoundError();
  const today = cairoDate(now);
  const period = periodOf(today);
  return db.transaction(async (tx) => {
    await lockPayingStudent(tx, centerId, studentId);
    await ensureMonthlyCharges(tx, { period, centerId, studentId });

    const [s] = await tx
      .select({ id: students.id, name: students.fullName, code: students.code, status: students.status })
      .from(students)
      .where(and(eq(students.id, studentId), eq(students.centerId, centerId)));
    if (!s) throw new NotFoundError();

    const open = await tx
      .select({ fee: sql<number>`COALESCE(${enrollments.monthlyFeeOverride}, ${groups.monthlyFee})`.mapWith(Number), ...groupParts })
      .from(enrollments)
      .innerJoin(groups, and(eq(groups.id, enrollments.groupId), eq(groups.centerId, enrollments.centerId)))
      .innerJoin(levels, and(eq(levels.id, groups.levelId), eq(levels.centerId, groups.centerId)))
      .innerJoin(subjects, and(eq(subjects.id, groups.subjectId), eq(subjects.centerId, groups.centerId)))
      .innerJoin(teachers, and(eq(teachers.id, groups.teacherId), eq(teachers.centerId, groups.centerId)))
      .where(and(eq(enrollments.studentId, studentId), eq(enrollments.centerId, centerId), isNull(enrollments.endDate)))
      .orderBy(asc(enrollments.startDate), asc(enrollments.createdAt), asc(enrollments.id));

    const ledger = await readLedger(tx, centerId, studentId, today);
    const thisMonthRemaining = ledger.charges
      .filter((c) => c.kind === "monthly" && c.label.period === period)
      .reduce((sum, c) => sum + c.remaining, 0);
    return {
      student: {
        id: s.id,
        name: s.name,
        code: s.code,
        active: s.status === "active",
        groups: open.map((g) => groupDisplayName(toGroupParts(g), "ar")),
      },
      ledger: can(actor, "payments.view")
        ? ledger
        : { ...ledger, charges: ledger.charges.map((c) => ({ ...c, waiveReason: null })) },
      monthlyFees: open.reduce((sum, g) => sum + g.fee, 0),
      thisMonthRemaining,
      offers: await offersFor(tx, centerId, studentId, today),
    };
  });
}

/**
 * Takes a payment (`payments.add`, one branch), §5.5 step 4. Without `chargeIds` the money
 * pays every open fee oldest first (due date, then creation, then id), due or not; with them,
 * only those fees, in that same order (each must be an open fee of the student, else
 * `chargeNotOpen`: someone paid or forgave it meanwhile). What is left is credit. Every
 * allocation is capped by the fee's remaining as read under the student's lock, so no fee is
 * ever over-paid. Allocation rows are written with `on_receipt` true: they are what the
 * receipt prints. Deleted, hidden or another branch's student: not found.
 */
export async function collectPayment(
  db: Db,
  actor: Actor,
  scope: CenterScope,
  input: { studentId: string; amount: number; chargeIds?: string[]; note?: string | null },
  now: Date = new Date(),
): Promise<{ paymentId: string; receiptNo: number }> {
  requirePermission(actor, "payments.add");
  const centerId = requireWriteCenter(scope);
  const d = parseInput(
    collectSchema,
    { amount: input.amount, chargeIds: input.chargeIds, note: input.note },
    { maxLengths: { note: NOTE_MAX } },
  );
  const studentId = input.studentId;
  if (!isUuid(studentId)) throw new NotFoundError();
  const ticked = d.chargeIds === undefined ? null : new Set(d.chargeIds);
  if (ticked !== null && [...ticked].some((id) => !isUuid(id))) throw new ValidationError("chargeNotOpen");
  const today = cairoDate(now);

  return db.transaction(async (tx) => {
    const s = await lockPayingStudent(tx, centerId, studentId);
    const [student] = await tx
      .select({ code: students.code })
      .from(students)
      .where(and(eq(students.id, s.id), eq(students.centerId, centerId)));

    // Open fees as they stand under the lock, oldest first.
    const open = await tx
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
    if (ticked !== null) {
      const openIds = new Set(open.map((c) => c.id));
      for (const id of ticked) if (!openIds.has(id)) throw new ValidationError("chargeNotOpen");
    }
    const targets = ticked === null ? open : open.filter((c) => ticked.has(c.id));

    const receiptNo = await nextReceiptNo(tx, centerId);
    const [payment] = await tx
      .insert(payments)
      .values({
        centerId,
        studentId,
        receiptNo,
        amount: d.amount,
        receivedBy: actor.userId,
        receivedAt: now,
        note: d.note,
        // Placeholders: the snapshots are written below, once the allocations are in.
        owesAfter: 0,
        creditAfter: 0,
      })
      .returning({ id: payments.id });

    let left = d.amount;
    const rows: { centerId: string; paymentId: string; chargeId: string; amount: number; onReceipt: boolean }[] = [];
    for (const c of targets) {
      if (left <= 0) break;
      const take = Math.min(left, c.remaining);
      if (take <= 0) continue;
      rows.push({ centerId, paymentId: payment.id, chargeId: c.id, amount: take, onReceipt: true });
      left -= take;
    }
    if (rows.length > 0) await tx.insert(paymentAllocations).values(rows);

    const after = await readLedger(tx, centerId, studentId, today);
    await tx
      .update(payments)
      .set({ owesAfter: after.owes, creditAfter: after.credit })
      .where(and(eq(payments.id, payment.id), eq(payments.centerId, centerId)));

    await recordActivity(tx, {
      actor,
      centerId,
      action: "payment.collect",
      entity: "student",
      entityId: studentId,
      details: { code: student?.code ?? null, paymentId: payment.id, receiptNo, amount: d.amount },
    });
    return { paymentId: payment.id, receiptNo };
  });
}
