"use server";

import { db } from "@/db/client";
import type { ActionResult } from "@/lib/action-result";
import { canAny } from "@/lib/permissions";
import { authorize, parseId, runAction, runQuery } from "@/server/guard";
import {
  createRequirement,
  deleteRequirement,
  getRequirement,
  optIn,
  optOut,
  updateRequirement,
  type RequirementDetail,
  type RequirementInput,
  type RequirementOpened,
} from "@/server/payments/requirements";

// One-off charges' actions (spec 2026-12-14-payments-design §5.8). The services check the
// permission, the one-branch rule and every field themselves; each action guards too.

/** Creates a requirement; answers with how many students were charged. */
export async function createRequirementAction(
  input: RequirementInput,
): Promise<ActionResult<{ id: string; charged: number }>> {
  return runAction(async () => {
    const { actor, scope } = await authorize("payments.edit");
    return createRequirement(db, actor, scope, input);
  });
}

/** Saves an edit; `opened` is what its form showed when opened, so an old form never undoes a newer edit. */
export async function updateRequirementAction(
  id: string,
  input: RequirementInput,
  opened: RequirementOpened,
): Promise<ActionResult> {
  return runAction(async () => {
    const { actor, scope } = await authorize("payments.edit");
    await updateRequirement(db, actor, scope, parseId(id), input, opened);
  });
}

export async function deleteRequirementAction(id: string): Promise<ActionResult> {
  return runAction(async () => {
    const { actor, scope } = await authorize("payments.edit");
    await deleteRequirement(db, actor, scope, parseId(id));
  });
}

/** One requirement and its students, read again by its page. */
export async function requirementAction(id: string): Promise<ActionResult<RequirementDetail>> {
  return runQuery(async () => {
    const { actor, scope } = await authorize("payments.view");
    return getRequirement(db, actor, scope, parseId(id));
  });
}

/** Ticks a student into an optional requirement, from its page or the collect screen («ضيف»). */
export async function optInAction(requirementId: string, studentId: string): Promise<ActionResult> {
  return runAction(async () => {
    const { actor, scope } = await authorize((a) => canAny(a, ["payments.add", "payments.edit"]));
    await optIn(db, actor, scope, parseId(requirementId), parseId(studentId));
  });
}

/** Unticks a student, if nothing was paid. */
export async function optOutAction(requirementId: string, studentId: string): Promise<ActionResult> {
  return runAction(async () => {
    const { actor, scope } = await authorize("payments.edit");
    await optOut(db, actor, scope, parseId(requirementId), parseId(studentId));
  });
}
