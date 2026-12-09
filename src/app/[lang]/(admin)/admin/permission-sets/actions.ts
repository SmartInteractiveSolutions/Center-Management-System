"use server";

import { db } from "@/db/client";
import type { ActionResult } from "@/lib/action-result";
import { canManagePermissionSets } from "@/lib/permissions";
import { authorize, parseId, runAction } from "@/server/guard";
import {
  createPermissionSet,
  deletePermissionSet,
  updatePermissionSet,
} from "@/server/permission-sets";

/** A text field of the form, or undefined when it is missing or not text. */
function text(form: FormData, name: string): string | undefined {
  const v = form.get(name);
  return typeof v === "string" ? v : undefined;
}

/** The ticked cells: every text value of `permissions` (the service checks and normalizes them). */
function setFields(form: FormData) {
  return {
    name: text(form, "name"),
    nameEn: text(form, "nameEn"),
    scope: text(form, "scope"),
    permissions: form.getAll("permissions").filter((v): v is string => typeof v === "string"),
  };
}

export async function createPermissionSetAction(
  _prev: ActionResult<unknown> | null,
  form: FormData,
): Promise<ActionResult<{ id: string }>> {
  return runAction(async () => {
    const { actor, scope } = await authorize(canManagePermissionSets);
    return createPermissionSet(db, actor, scope, setFields(form));
  });
}

export async function updatePermissionSetAction(
  id: string,
  _prev: ActionResult<unknown> | null,
  form: FormData,
): Promise<ActionResult> {
  return runAction(async () => {
    const { actor, scope } = await authorize(canManagePermissionSets);
    await updatePermissionSet(db, actor, scope, parseId(id), setFields(form));
  });
}

export async function deletePermissionSetAction(id: string): Promise<ActionResult> {
  return runAction(async () => {
    const { actor, scope } = await authorize(canManagePermissionSets);
    await deletePermissionSet(db, actor, scope, parseId(id));
  });
}
