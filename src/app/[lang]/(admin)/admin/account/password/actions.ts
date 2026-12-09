"use server";

import { headers } from "next/headers";
import type { ActionResult } from "@/lib/action-result";
import { authorize, runAction } from "@/server/guard";
import { auth } from "@/server/auth";
import { changeOwnPassword } from "@/server/own-password";

function text(form: FormData, name: string): string | undefined {
  const v = form.get(name);
  return typeof v === "string" ? v : undefined;
}

/** Any signed-in admin may change their own password. Nothing but a result code comes back. */
export async function changeOwnPasswordAction(
  _prev: ActionResult<unknown> | null,
  form: FormData,
): Promise<ActionResult> {
  return runAction(async () => {
    await authorize();
    await changeOwnPassword(auth, await headers(), {
      currentPassword: text(form, "currentPassword"),
      newPassword: text(form, "newPassword"),
      confirmPassword: text(form, "confirmPassword"),
    });
  });
}
