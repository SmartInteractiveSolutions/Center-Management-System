"use server";

import { db } from "@/db/client";
import type { ActionResult } from "@/lib/action-result";
import { can, canManageCards } from "@/lib/permissions";
import { authorize, parseId, runAction, runQuery } from "@/server/guard";
import {
  createCardBatch,
  getBatchPrintData,
  lookupCard,
  type BatchPrintData,
  type CardLookup,
} from "@/server/students/cards";

/** A text field of the form, or undefined when it is missing or not text. */
function text(form: FormData, name: string): string | undefined {
  const v = form.get(name);
  return typeof v === "string" ? v : undefined;
}

export async function createCardBatchAction(
  _prev: ActionResult<unknown> | null,
  form: FormData,
): Promise<ActionResult<{ id: string; firstCode: string; lastCode: string }>> {
  return runAction(async () => {
    const { actor, scope } = await authorize(canManageCards);
    return createCardBatch(db, actor, scope, { count: text(form, "count"), note: text(form, "note") });
  });
}

/** What the browser needs to build a batch's print files. Read-only: no refresh. */
export async function getBatchPrintDataAction(batchId: string): Promise<ActionResult<BatchPrintData>> {
  return runQuery(async () => {
    const { actor, scope } = await authorize(canManageCards);
    return getBatchPrintData(db, actor, scope, parseId(batchId));
  });
}

/** What a scanned or typed card code is, in the chosen branch. Read-only: no refresh, so a scan stays fast. */
export async function lookupCardAction(raw: string): Promise<ActionResult<CardLookup>> {
  return runQuery(async () => {
    const { actor, scope } = await authorize((a) => can(a, "students.view") || can(a, "students.add"));
    return lookupCard(db, actor, scope, typeof raw === "string" ? raw.slice(0, 40) : "");
  });
}
