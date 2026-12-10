"use server";

import { db } from "@/db/client";
import type { ActionResult } from "@/lib/action-result";
import { authorize, parseId, runAction } from "@/server/guard";
import { updateParent } from "@/server/students/parents";

/** A text field of the form, or undefined when it is missing or not text. */
function text(form: FormData, name: string): string | undefined {
  const v = form.get(name);
  return typeof v === "string" ? v : undefined;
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
