"use server";

import { redirect } from "next/navigation";
import { db } from "@/db/client";
import type { ActionResult } from "@/lib/action-result";
import { isLocale, localizePath } from "@/i18n/config";
import { authorize, parseId, runAction } from "@/server/guard";
import { refreshSite } from "@/server/site/cached";
import {
  addGroupPause,
  createGroup,
  deleteGroupPause,
  setGroupActive,
  updateGroup,
} from "@/server/setup/groups";

/** A text field of the form, or undefined when it is missing or not text. */
function text(form: FormData, name: string): string | undefined {
  const v = form.get(name);
  return typeof v === "string" ? v : undefined;
}

function groupFields(form: FormData) {
  return {
    levelId: text(form, "levelId"),
    subjectId: text(form, "subjectId"),
    teacherId: text(form, "teacherId"),
    roomId: text(form, "roomId"),
    // The service wants numbers 0-6; anything else becomes NaN and is rejected there.
    weekdays: form.getAll("weekdays").map((v) => (typeof v === "string" && v.trim() !== "" ? Number(v) : NaN)),
    startTime: text(form, "startTime"),
    endTime: text(form, "endTime"),
    monthlyFee: text(form, "monthlyFee"),
    showOnWebsite: text(form, "showOnWebsite") === "true",
  };
}

/** `locale` is bound by the page and checked here; the new group's page is opened only after the save succeeded. */
export async function createGroupAction(
  locale: string,
  _prev: ActionResult<unknown> | null,
  form: FormData,
): Promise<ActionResult<{ id: string }>> {
  if (!isLocale(locale)) return { ok: false, error: { code: "unknown" } };
  const result = await runAction(async () => {
    const { actor, scope } = await authorize("groups.manage");
    const result = await createGroup(db, actor, scope, groupFields(form));
    refreshSite();
    return result;
  });
  if (result.ok) redirect(localizePath(locale, `/admin/groups/${result.data.id}`));
  return result;
}

export async function updateGroupAction(
  id: string,
  _prev: ActionResult<unknown> | null,
  form: FormData,
): Promise<ActionResult> {
  return runAction(async () => {
    const { actor, scope } = await authorize("groups.manage");
    await updateGroup(db, actor, scope, parseId(id), groupFields(form));
    refreshSite();
  });
}

export async function setGroupActiveAction(id: string, active: boolean): Promise<ActionResult> {
  return runAction(async () => {
    const { actor, scope } = await authorize("groups.manage");
    await setGroupActive(db, actor, scope, parseId(id), active === true);
    refreshSite();
  });
}

export async function addGroupPauseAction(
  groupId: string,
  _prev: ActionResult<unknown> | null,
  form: FormData,
): Promise<ActionResult<{ id: string }>> {
  return runAction(async () => {
    const { actor, scope } = await authorize("groups.manage");
    const pause = await addGroupPause(db, actor, scope, parseId(groupId), {
      fromMonth: text(form, "fromMonth"),
      toMonth: text(form, "toMonth"),
      reason: text(form, "reason"),
    });
    refreshSite();
    return pause;
  });
}

export async function deleteGroupPauseAction(pauseId: string): Promise<ActionResult> {
  return runAction(async () => {
    const { actor, scope } = await authorize("groups.manage");
    await deleteGroupPause(db, actor, scope, parseId(pauseId));
    refreshSite();
  });
}
