"use server";

import { db } from "@/db/client";
import type { ActionResult } from "@/lib/action-result";
import { can } from "@/lib/permissions";
import { authorize, parseId, runAction, runQuery } from "@/server/guard";
import { findParentByPhone, type FoundParent } from "@/server/students/parents";
import { registerInputFromForm, registerStudent, restoreStudent } from "@/server/students/students";

// The Students page and the «طالب جديد» popup. Card look-ups are `lookupCardAction` (cards/actions).

/** Registers the popup's student (field names: `registerInputFromForm`). The caller opens the profile. */
export async function registerStudentAction(
  _prev: ActionResult<unknown> | null,
  form: FormData,
): Promise<ActionResult<{ id: string; code: string }>> {
  return runAction(async () => {
    const { actor, scope } = await authorize("students.add");
    return registerStudent(db, actor, scope, registerInputFromForm(form));
  });
}

/** The branch's family with this phone, as the popup's phone is typed. Read-only: no refresh. */
export async function findParentByPhoneAction(raw: string): Promise<ActionResult<FoundParent | null>> {
  return runQuery(async () => {
    const { actor, scope } = await authorize((a) => can(a, "students.add") || can(a, "parents.view"));
    return findParentByPhone(db, actor, scope, typeof raw === "string" ? raw.slice(0, 40) : "");
  });
}

/** Brings a deleted student back, from a scan of their card on the Students page. */
export async function restoreStudentAction(studentId: string): Promise<ActionResult> {
  return runAction(async () => {
    const { actor, scope } = await authorize("students.delete");
    await restoreStudent(db, actor, scope, parseId(studentId));
  });
}
