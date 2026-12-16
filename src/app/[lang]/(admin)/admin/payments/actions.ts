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

// The collect screen's actions (spec 2026-12-14-payments-design §5.5). The services check the
// permission and the one-branch rule themselves; each action guards too.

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
