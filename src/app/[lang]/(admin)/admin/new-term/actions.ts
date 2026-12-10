"use server";

import { db } from "@/db/client";
import type { ActionResult } from "@/lib/action-result";
import { canRunTermCleanup } from "@/lib/permissions";
import { authorize, parseId, runAction } from "@/server/guard";
import { startTermCleanup, undoTermCleanup } from "@/server/students/term-cleanup";

/** A text field of the form, or undefined when it is missing or not text. */
function text(form: FormData, name: string): string | undefined {
  const v = form.get(name);
  return typeof v === "string" ? v : undefined;
}

/** Starts the new-term clean-up of the chosen branch, once its name is typed back. */
export async function startTermCleanupAction(
  _prev: ActionResult<unknown> | null,
  form: FormData,
): Promise<ActionResult<{ id: string }>> {
  return runAction(async () => {
    const { actor, scope } = await authorize(canRunTermCleanup);
    return startTermCleanup(db, actor, scope, { confirmName: text(form, "confirmName") });
  });
}

/** Undoes a pending clean-up; refused with `cleanupClashes` (and the phones) when a family came back. */
export async function undoTermCleanupAction(id: string): Promise<ActionResult> {
  return runAction(async () => {
    const { actor, scope } = await authorize(canRunTermCleanup);
    await undoTermCleanup(db, actor, scope, parseId(id));
  });
}
