"use server";

import { db } from "@/db/client";
import type { ActionResult } from "@/lib/action-result";
import { authorize, parseId, runAction } from "@/server/guard";
import { createParent, deleteParent, updateParent } from "@/server/students/parents";

/** A text field of the form, or undefined when it is missing or not text. */
function text(form: FormData, name: string): string | undefined {
  const v = form.get(name);
  return typeof v === "string" ? v : undefined;
}

/** «ولي أمر جديد»: a family on its own (`name`, `phone`, `phone2`), in the chosen branch. */
export async function createParentAction(
  _prev: ActionResult<unknown> | null,
  form: FormData,
): Promise<ActionResult<{ id: string }>> {
  return runAction(async () => {
    const { actor, scope } = await authorize("parents.add");
    return createParent(db, actor, scope, {
      name: text(form, "name"),
      phone: text(form, "phone"),
      phone2: text(form, "phone2"),
    });
  });
}

/** Deletes a family with no students (else `parentHasStudents`); its login stops working. */
export async function deleteParentAction(id: string): Promise<ActionResult> {
  return runAction(async () => {
    const { actor, scope } = await authorize("parents.delete");
    await deleteParent(db, actor, scope, parseId(id));
  });
}

/** A family's name and phones (`name`, `phone`, `phone2`); every sibling sees the change. */
export async function updateParentAction(
  id: string,
  _prev: ActionResult<unknown> | null,
  form: FormData,
): Promise<ActionResult> {
  return runAction(async () => {
    const { actor, scope } = await authorize("parents.edit");
    await updateParent(db, actor, scope, parseId(id), {
      name: text(form, "name"),
      phone: text(form, "phone"),
      phone2: text(form, "phone2"),
    });
  });
}
