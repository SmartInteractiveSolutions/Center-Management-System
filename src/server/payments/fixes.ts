import { and, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { charges, payments, refunds, students } from "@/db/schema";
import type { Db, Executor } from "@/db/types";
import { cairoDate } from "@/lib/cairo-today";
import { NotFoundError, ValidationError } from "@/lib/errors";
import { requirePermission } from "@/lib/permissions";
import { recordActivity } from "../activity";
import type { Actor } from "../actor";
import { isUuid, requireWriteCenter, type CenterScope } from "../scope";
import { parseInput } from "../validate";
import { amountSchema } from "./collect";
import { applyCredit, lockStudent, paidOf, readLedger } from "./ledger";

// Fixing mistakes (spec 2026-12-14-payments-design §5.7): cancel a receipt, forgive or change
// a fee, refund credit. Each needs a reason (trimmed, 1–200 characters), refuses the
// all-branches scope, and is logged with the actor, the amounts and the reason. Each runs in
// one transaction that holds the branch and then locks the student (`lockStudent`): for a
// payment or a fee, its student is read (in the branch, else not found), locked, and then the
// row is read again under the lock. A student hidden by a clean-up is not found; a deleted one can still be fixed.

const REASON_MAX = 200;

const reasonSchema = z.string("required").trim().min(1, "required").max(REASON_MAX, "tooLong");

function parseReason(reason: unknown): string {
  return parseInput(z.object({ reason: reasonSchema }), { reason }, { maxLengths: { reason: REASON_MAX } }).reason;
}

function parseAmount(amount: unknown): number {
  return parseInput(z.object({ amount: amountSchema }), { amount }).amount;
}

async function codeOf(ex: Executor, centerId: string, studentId: string): Promise<string | null> {
  const [s] = await ex
    .select({ code: students.code })
    .from(students)
    .where(and(eq(students.id, studentId), eq(students.centerId, centerId)));
  return s?.code ?? null;
}

/** Locks the student; not found when a clean-up hid them (seen under the lock, so none slips by). */
async function lockShownStudent(ex: Executor, centerId: string, studentId: string): Promise<void> {
  if ((await lockStudent(ex, centerId, studentId)).hidden) throw new NotFoundError();
}

/** The student of a payment of the branch, locked; not found when the payment isn't in the branch. */
async function lockPaymentStudent(ex: Executor, centerId: string, paymentId: string): Promise<string> {
  const [p] = await ex
    .select({ studentId: payments.studentId })
    .from(payments)
    .where(and(eq(payments.id, paymentId), eq(payments.centerId, centerId)));
  if (!p) throw new NotFoundError();
  await lockShownStudent(ex, centerId, p.studentId);
  return p.studentId;
}

/** The student of a fee of the branch, locked; not found when the fee isn't in the branch. */
async function lockChargeStudent(ex: Executor, centerId: string, chargeId: string): Promise<string> {
  const [c] = await ex
    .select({ studentId: charges.studentId })
    .from(charges)
    .where(and(eq(charges.id, chargeId), eq(charges.centerId, centerId)));
  if (!c) throw new NotFoundError();
  await lockShownStudent(ex, centerId, c.studentId);
  return c.studentId;
}

/** A fee read again under its student's lock, with what is paid of it (non-voided payments). */
async function readCharge(ex: Executor, centerId: string, chargeId: string) {
  const [c] = await ex
    .select({
      id: charges.id,
      studentId: charges.studentId,
      period: charges.period,
      amount: charges.amount,
      waived: sql<boolean>`${charges.waivedAt} IS NOT NULL`,
      paid: sql<number>`${paidOf("charges")}`.mapWith(Number),
      adjusted: charges.adjusted,
      // The requirement's own amount; null for a monthly fee. Names written out: Drizzle drops
      // the table's name from a one-table select's fields.
      price: sql<number | null>`(SELECT r.amount FROM payment_requirements r
        WHERE r.id = charges.requirement_id AND r.center_id = charges.center_id)`,
    })
    .from(charges)
    .where(and(eq(charges.id, chargeId), eq(charges.centerId, centerId)));
  if (!c) throw new NotFoundError();
  return c;
}

/**
 * Cancels a receipt (`payments.delete`): marks it voided, so its allocations stop counting
 * (the rows stay, for the receipt), then re-applies the student's credit to what reopened.
 * Already cancelled: `alreadyVoided`. Refused with `refunded`, and nothing changes, when the
 * student's credit would go below 0 (part of this money was already refunded).
 */
export async function voidPayment(
  db: Db,
  actor: Actor,
  scope: CenterScope,
  paymentId: string,
  reason: string,
  now: Date = new Date(),
): Promise<void> {
  requirePermission(actor, "payments.delete");
  const centerId = requireWriteCenter(scope);
  const why = parseReason(reason);
  if (!isUuid(paymentId)) throw new NotFoundError();
  await db.transaction(async (tx) => {
    const studentId = await lockPaymentStudent(tx, centerId, paymentId);
    const [p] = await tx
      .select({ receiptNo: payments.receiptNo, amount: payments.amount, voidedAt: payments.voidedAt })
      .from(payments)
      .where(and(eq(payments.id, paymentId), eq(payments.centerId, centerId)));
    if (!p) throw new NotFoundError();
    if (p.voidedAt !== null) throw new ValidationError("alreadyVoided");

    await tx
      .update(payments)
      .set({ voidedAt: now, voidedBy: actor.userId, voidReason: why })
      .where(and(eq(payments.id, paymentId), eq(payments.centerId, centerId)));
    // Throwing rolls the void back: nothing changes.
    const after = await readLedger(tx, centerId, studentId, cairoDate(now));
    if (after.credit < 0) throw new ValidationError("refunded");
    await applyCredit(tx, centerId, studentId);

    await recordActivity(tx, {
      actor,
      centerId,
      action: "payment.void",
      entity: "student",
      entityId: studentId,
      details: {
        code: await codeOf(tx, centerId, studentId),
        paymentId,
        receiptNo: p.receiptNo,
        amount: p.amount,
        reason: why,
      },
    });
  });
}

/**
 * Forgives what is left of a fee (`payments.edit`): money already paid stays allocated. Not
 * undoable. Already forgiven: `alreadyWaived`; nothing left (fully paid): `nothingLeft`.
 * Logs `charge.waive` with the forgiven amount, and returns it (piasters).
 */
export async function waiveCharge(
  db: Db,
  actor: Actor,
  scope: CenterScope,
  chargeId: string,
  reason: string,
  now: Date = new Date(),
): Promise<number> {
  requirePermission(actor, "payments.edit");
  const centerId = requireWriteCenter(scope);
  const why = parseReason(reason);
  if (!isUuid(chargeId)) throw new NotFoundError();
  return db.transaction(async (tx) => {
    const studentId = await lockChargeStudent(tx, centerId, chargeId);
    const c = await readCharge(tx, centerId, chargeId);
    if (c.waived) throw new ValidationError("alreadyWaived");
    const forgiven = c.amount - c.paid;
    if (forgiven <= 0) throw new ValidationError("nothingLeft");

    await tx
      .update(charges)
      .set({ waivedAt: now, waivedBy: actor.userId, waiveReason: why })
      .where(and(eq(charges.id, chargeId), eq(charges.centerId, centerId)));
    await recordActivity(tx, {
      actor,
      centerId,
      action: "charge.waive",
      entity: "student",
      entityId: studentId,
      details: {
        code: await codeOf(tx, centerId, studentId),
        chargeId,
        period: c.period,
        amount: forgiven,
        reason: why,
      },
    });
    return forgiven;
  });
}

/**
 * Changes a fee's amount (`payments.edit`): 1..999999999 piasters and not below what is
 * already paid (`belowPaid`); a forgiven fee can't change (`alreadyWaived`). Raising it
 * re-applies the student's credit. The charge is marked `adjusted`, so its requirement's next new
 * amount leaves it alone; setting it to the requirement's own amount clears the mark, so it
 * follows again (ruling 22). The same amount otherwise changes nothing, marks nothing and logs
 * nothing. Logs `charge.adjust` with `{ from, to }`.
 */
export async function adjustCharge(
  db: Db,
  actor: Actor,
  scope: CenterScope,
  chargeId: string,
  amount: number,
  reason: string,
): Promise<void> {
  requirePermission(actor, "payments.edit");
  const centerId = requireWriteCenter(scope);
  const to = parseAmount(amount);
  const why = parseReason(reason);
  if (!isUuid(chargeId)) throw new NotFoundError();
  await db.transaction(async (tx) => {
    const studentId = await lockChargeStudent(tx, centerId, chargeId);
    const c = await readCharge(tx, centerId, chargeId);
    if (c.waived) throw new ValidationError("alreadyWaived");
    if (to < c.paid) throw new ValidationError("belowPaid");
    const adjusted = to !== c.price;
    if (to === c.amount && (adjusted || !c.adjusted)) return;

    await tx
      .update(charges)
      .set({ amount: to, adjusted })
      .where(and(eq(charges.id, chargeId), eq(charges.centerId, centerId)));
    if (to > c.amount) await applyCredit(tx, centerId, studentId);
    await recordActivity(tx, {
      actor,
      centerId,
      action: "charge.adjust",
      entity: "student",
      entityId: studentId,
      details: {
        code: await codeOf(tx, centerId, studentId),
        chargeId,
        period: c.period,
        from: c.amount,
        to,
        reason: why,
      },
    });
  });
}

/**
 * Gives credit back in cash (`payments.delete`): 1..999999999 piasters and no more than the
 * student's credit (`overCredit`). Final: a mistaken refund is corrected by taking a payment.
 * Logs `payment.refund`.
 */
export async function refundCredit(
  db: Db,
  actor: Actor,
  scope: CenterScope,
  studentId: string,
  amount: number,
  reason: string,
  now: Date = new Date(),
): Promise<void> {
  requirePermission(actor, "payments.delete");
  const centerId = requireWriteCenter(scope);
  const value = parseAmount(amount);
  const why = parseReason(reason);
  if (!isUuid(studentId)) throw new NotFoundError();
  await db.transaction(async (tx) => {
    await lockShownStudent(tx, centerId, studentId);
    const ledger = await readLedger(tx, centerId, studentId, cairoDate(now));
    if (value > ledger.credit) throw new ValidationError("overCredit");

    const [row] = await tx
      .insert(refunds)
      .values({ centerId, studentId, amount: value, reason: why, refundedBy: actor.userId, refundedAt: now })
      .returning({ id: refunds.id });
    await recordActivity(tx, {
      actor,
      centerId,
      action: "payment.refund",
      entity: "student",
      entityId: studentId,
      details: { code: await codeOf(tx, centerId, studentId), refundId: row.id, amount: value, reason: why },
    });
  });
}
