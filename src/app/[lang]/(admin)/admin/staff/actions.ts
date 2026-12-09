"use server";

import { redirect } from "next/navigation";
import { db } from "@/db/client";
import type { ActionResult } from "@/lib/action-result";
import { isLocale, localizePath } from "@/i18n/config";
import { auth } from "@/server/auth";
import {
  createAccount,
  resetAccountPassword,
  setAccountActive,
  setAccountPermissions,
  updateAccount,
} from "@/server/accounts";
import { authorize, parseUserId, runAction } from "@/server/guard";

/** A text field of the form, or undefined when it is missing or not text. */
function text(form: FormData, name: string): string | undefined {
  const v = form.get(name);
  return typeof v === "string" ? v : undefined;
}

function permissionValues(form: FormData): string[] {
  return form.getAll("permissions").filter((v): v is string => typeof v === "string");
}

/**
 * `locale` is bound by the page and checked here; the new account's page opens only after
 * the save succeeded. Only the new id comes back, never the password.
 */
export async function createAccountAction(
  locale: string,
  _prev: ActionResult<unknown> | null,
  form: FormData,
): Promise<ActionResult<{ id: string }>> {
  if (!isLocale(locale)) return { ok: false, error: { code: "unknown" } };
  const result = await runAction(async () => {
    const { actor, scope } = await authorize("accounts.manage");
    return createAccount(db, auth, actor, scope, {
      name: text(form, "name"),
      username: text(form, "username"),
      password: text(form, "password"),
      role: text(form, "role"),
      phone: text(form, "phone"),
      permissions: permissionValues(form),
    });
  });
  if (result.ok) redirect(localizePath(locale, `/admin/staff/${result.data.id}`));
  return result;
}

export async function updateAccountAction(
  id: string,
  _prev: ActionResult<unknown> | null,
  form: FormData,
): Promise<ActionResult> {
  return runAction(async () => {
    const { actor, scope } = await authorize("accounts.manage");
    await updateAccount(db, actor, scope, parseUserId(id), {
      name: text(form, "name"),
      phone: text(form, "phone"),
      role: text(form, "role"),
    });
  });
}

export async function setAccountPermissionsAction(
  id: string,
  _prev: ActionResult<unknown> | null,
  form: FormData,
): Promise<ActionResult> {
  return runAction(async () => {
    const { actor, scope } = await authorize("accounts.manage");
    await setAccountPermissions(db, actor, scope, parseUserId(id), permissionValues(form));
  });
}

export async function resetAccountPasswordAction(
  id: string,
  _prev: ActionResult<unknown> | null,
  form: FormData,
): Promise<ActionResult> {
  return runAction(async () => {
    const { actor, scope } = await authorize("accounts.manage");
    await resetAccountPassword(db, auth, actor, scope, parseUserId(id), {
      password: text(form, "password"),
    });
  });
}

export async function setAccountActiveAction(id: string, active: boolean): Promise<ActionResult> {
  return runAction(async () => {
    const { actor, scope } = await authorize("accounts.manage");
    await setAccountActive(db, auth, actor, scope, parseUserId(id), active === true);
  });
}
