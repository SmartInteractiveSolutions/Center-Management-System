"use server";

import { db } from "@/db/client";
import type { ActionResult } from "@/lib/action-result";
import { auth } from "@/server/auth";
import {
  createAccount,
  resetAccountPassword,
  setAccountActive,
  setAccountPermissionSet,
  updateAccount,
} from "@/server/accounts";
import { authorize, parseUserId, runAction } from "@/server/guard";

/** A text field of the form, or undefined when it is missing or not text. */
function text(form: FormData, name: string): string | undefined {
  const v = form.get(name);
  return typeof v === "string" ? v : undefined;
}

/** Only the new id comes back, never the password. The caller decides what opens next. */
export async function createAccountAction(
  _prev: ActionResult<unknown> | null,
  form: FormData,
): Promise<ActionResult<{ id: string }>> {
  return runAction(async () => {
    const { actor, scope } = await authorize("staff.add");
    return createAccount(db, auth, actor, scope, {
      name: text(form, "name"),
      email: text(form, "email"),
      password: text(form, "password"),
      role: text(form, "role"),
      phone: text(form, "phone"),
      permissionSetId: text(form, "permissionSetId"),
    });
  });
}

export async function updateAccountAction(
  id: string,
  _prev: ActionResult<unknown> | null,
  form: FormData,
): Promise<ActionResult> {
  return runAction(async () => {
    const { actor, scope } = await authorize("staff.edit");
    await updateAccount(db, actor, scope, parseUserId(id), {
      name: text(form, "name"),
      phone: text(form, "phone"),
      role: text(form, "role"),
      email: text(form, "email"),
    });
  });
}

export async function setAccountPermissionSetAction(
  id: string,
  _prev: ActionResult<unknown> | null,
  form: FormData,
): Promise<ActionResult> {
  return runAction(async () => {
    const { actor, scope } = await authorize("staff.edit");
    await setAccountPermissionSet(db, actor, scope, parseUserId(id), text(form, "permissionSetId"));
  });
}

export async function resetAccountPasswordAction(
  id: string,
  _prev: ActionResult<unknown> | null,
  form: FormData,
): Promise<ActionResult> {
  return runAction(async () => {
    const { actor, scope } = await authorize("staff.edit");
    await resetAccountPassword(db, auth, actor, scope, parseUserId(id), {
      password: text(form, "password"),
    });
  });
}

export async function setAccountActiveAction(id: string, active: boolean): Promise<ActionResult> {
  return runAction(async () => {
    const { actor, scope } = await authorize("staff.edit");
    await setAccountActive(db, auth, actor, scope, parseUserId(id), active === true);
  });
}
