"use server";

import { db } from "@/db/client";
import type { ActionResult } from "@/lib/action-result";
import { canManageBranches } from "@/lib/roles";
import { createBranch, setBranchActive, updateBranch } from "@/server/branches/branches";
import { deleteBranch, restoreBranch } from "@/server/branches/deletion";
import { branchCounts, type CountKey } from "@/server/branches/registry";
import { authorize, parseId, runAction } from "@/server/guard";
import { refreshSite } from "@/server/site/cached";

/** A text field of the form, or undefined when it is missing or not text. */
function text(form: FormData, name: string): string | undefined {
  const v = form.get(name);
  return typeof v === "string" ? v : undefined;
}

/** Every editable field, always sent: the service reads an omitted optional field as empty. */
function editableFields(form: FormData) {
  return {
    name: text(form, "name"),
    nameEn: text(form, "nameEn"),
    address: text(form, "address"),
    addressEn: text(form, "addressEn"),
    mapUrl: text(form, "mapUrl"),
    phones: text(form, "phones"),
  };
}

export async function createBranchAction(
  _prev: ActionResult<unknown> | null,
  form: FormData,
): Promise<ActionResult<{ id: string }>> {
  return runAction(async () => {
    const { actor } = await authorize(canManageBranches);
    const created = await createBranch(db, actor, {
      ...editableFields(form),
      code: text(form, "code"),
      codePrefix: text(form, "codePrefix"),
    });
    refreshSite();
    return created;
  });
}

export async function updateBranchAction(
  id: string,
  _prev: ActionResult<unknown> | null,
  form: FormData,
): Promise<ActionResult> {
  return runAction(async () => {
    const { actor } = await authorize(canManageBranches);
    await updateBranch(db, actor, parseId(id), editableFields(form));
    refreshSite();
  });
}

export async function setBranchActiveAction(id: string, active: boolean): Promise<ActionResult> {
  return runAction(async () => {
    const { actor } = await authorize(canManageBranches);
    await setBranchActive(db, actor, parseId(id), active === true);
    refreshSite();
  });
}

export async function deleteBranchAction(
  id: string,
  _prev: ActionResult<unknown> | null,
  form: FormData,
): Promise<ActionResult> {
  return runAction(async () => {
    const { actor } = await authorize(canManageBranches);
    await deleteBranch(db, actor, parseId(id), { confirmName: text(form, "confirmName") });
    refreshSite();
  });
}

export async function restoreBranchAction(id: string): Promise<ActionResult> {
  return runAction(async () => {
    const { actor } = await authorize(canManageBranches);
    await restoreBranch(db, actor, parseId(id));
    refreshSite();
  });
}

export async function branchCountsAction(id: string): Promise<ActionResult<Record<CountKey, number>>> {
  return runAction(async () => {
    await authorize(canManageBranches);
    return branchCounts(db, parseId(id));
  });
}
