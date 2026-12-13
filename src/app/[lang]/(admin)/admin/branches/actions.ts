"use server";

import { db } from "@/db/client";
import type { ActionResult } from "@/lib/action-result";
import { canManageWhatsApp } from "@/lib/permissions";
import { canManageBranches } from "@/lib/roles";
import { createBranch, setBranchActive, updateBranch } from "@/server/branches/branches";
import { deleteBranch, restoreBranch } from "@/server/branches/deletion";
import { branchCounts, type CountKey } from "@/server/branches/registry";
import { authorize, parseId, runAction, runQuery } from "@/server/guard";
import { refreshSite } from "@/server/site/cached";
import {
  deleteWhatsAppConnection,
  saveWhatsAppConnection,
  testWhatsAppConnection,
} from "@/server/whatsapp/connections";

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

// A branch's WhatsApp connection. The token is write-only: no action ever returns it.

export async function saveWhatsAppConnectionAction(
  centerId: string,
  _prev: ActionResult<unknown> | null,
  form: FormData,
): Promise<ActionResult> {
  return runAction(async () => {
    const { actor, scope } = await authorize(canManageWhatsApp);
    await saveWhatsAppConnection(db, actor, scope, {
      centerId: parseId(centerId),
      instanceId: text(form, "instanceId"),
      token: text(form, "token"),
      perMinute: text(form, "perMinute"),
    });
  });
}

export async function deleteWhatsAppConnectionAction(centerId: string): Promise<ActionResult> {
  return runAction(async () => {
    const { actor, scope } = await authorize(canManageWhatsApp);
    await deleteWhatsAppConnection(db, actor, scope, parseId(centerId));
  });
}

/** Read-only: whether the saved instance and token answer. */
export async function testWhatsAppConnectionAction(centerId: string): Promise<ActionResult<boolean>> {
  return runQuery(async () => {
    const { actor, scope } = await authorize(canManageWhatsApp);
    return testWhatsAppConnection(db, actor, scope, parseId(centerId));
  });
}
