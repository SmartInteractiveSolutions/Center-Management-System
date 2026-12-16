"use server";

import { db } from "@/db/client";
import type { ActionResult } from "@/lib/action-result";
import { authorize, parseId, runAction, runQuery } from "@/server/guard";
import {
  collectContext,
  collectPayment,
  findStudentForCollect,
  type CollectContext,
  type CollectFind,
} from "@/server/payments/collect";
import { adjustCharge, refundCredit, voidPayment, waiveCharge } from "@/server/payments/fixes";
import { studentMoney, type StudentMoney } from "@/server/payments/student-money";

// The collect screen's actions (spec 2026-12-14-payments-design §5.5) and the profile's
// «المدفوعات» tab's (§5.7, §5.9). The services check the permission and the one-branch rule
// themselves; each action guards too.

/** A scanned or typed card: the student it finds, or why it is refused (as attendance says it). */
export async function findStudentForCollectAction(raw: string): Promise<ActionResult<CollectFind>> {
  return runQuery(async () => {
    const { actor, scope } = await authorize("payments.add");
    return findStudentForCollect(db, actor, scope, raw);
  });
}

/** One student's fees, balance and groups. The screen keeps its own state, so nothing is revalidated. */
export async function collectContextAction(studentId: string): Promise<ActionResult<CollectContext>> {
  return runQuery(async () => {
    const { actor, scope } = await authorize("payments.add");
    return collectContext(db, actor, scope, parseId(studentId));
  });
}

/** Takes the payment (the service validates every field). */
export async function collectPaymentAction(input: {
  studentId: string;
  amount: number;
  chargeIds?: string[];
  note?: string | null;
}): Promise<ActionResult<{ paymentId: string; receiptNo: number }>> {
  return runAction(async () => {
    const { actor, scope } = await authorize("payments.add");
    return collectPayment(db, actor, scope, {
      studentId: parseId(input?.studentId),
      amount: input.amount,
      chargeIds: input.chargeIds,
      note: input.note,
    });
  });
}

/** One student's fees, receipts and refunds, read again by the profile's tab. */
export async function studentMoneyAction(studentId: string): Promise<ActionResult<StudentMoney>> {
  return runQuery(async () => {
    const { actor, scope } = await authorize("payments.view");
    return studentMoney(db, actor, scope, parseId(studentId));
  });
}

/** Cancels a receipt. */
export async function voidPaymentAction(paymentId: string, reason: string): Promise<ActionResult> {
  return runAction(async () => {
    const { actor, scope } = await authorize("payments.delete");
    await voidPayment(db, actor, scope, parseId(paymentId), reason);
  });
}

/** Forgives what is left of a fee; returns the amount forgiven (piasters). */
export async function waiveChargeAction(chargeId: string, reason: string): Promise<ActionResult<number>> {
  return runAction(async () => {
    const { actor, scope } = await authorize("payments.edit");
    return waiveCharge(db, actor, scope, parseId(chargeId), reason);
  });
}

/** Changes a fee's amount (piasters). */
export async function adjustChargeAction(chargeId: string, amount: number, reason: string): Promise<ActionResult> {
  return runAction(async () => {
    const { actor, scope } = await authorize("payments.edit");
    await adjustCharge(db, actor, scope, parseId(chargeId), amount, reason);
  });
}

/** Gives credit back in cash (piasters). */
export async function refundCreditAction(studentId: string, amount: number, reason: string): Promise<ActionResult> {
  return runAction(async () => {
    const { actor, scope } = await authorize("payments.delete");
    await refundCredit(db, actor, scope, parseId(studentId), amount, reason);
  });
}
