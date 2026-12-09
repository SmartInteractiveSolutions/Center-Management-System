"use server";

import { db } from "@/db/client";
import type { ActionResult } from "@/lib/action-result";
import { authorize, parseId, runAction } from "@/server/guard";
import { refreshSite } from "@/server/site/cached";
import { createLevel, deleteLevel, updateLevel } from "@/server/setup/levels";
import { createSubject, deleteSubject, updateSubject } from "@/server/setup/subjects";

/** A text field of the form, or undefined when it is missing or not text. */
function text(form: FormData, name: string): string | undefined {
  const v = form.get(name);
  return typeof v === "string" ? v : undefined;
}

function levelFields(form: FormData) {
  return { name: text(form, "name"), nameEn: text(form, "nameEn"), sortOrder: text(form, "sortOrder") };
}

function subjectFields(form: FormData) {
  return { name: text(form, "name"), nameEn: text(form, "nameEn") };
}

export async function createLevelAction(
  _prev: ActionResult<unknown> | null,
  form: FormData,
): Promise<ActionResult<{ id: string }>> {
  return runAction(async () => {
    const { actor, scope } = await authorize("settings.manage");
    const result = await createLevel(db, actor, scope, levelFields(form));
    refreshSite();
    return result;
  });
}

export async function updateLevelAction(
  id: string,
  _prev: ActionResult<unknown> | null,
  form: FormData,
): Promise<ActionResult> {
  return runAction(async () => {
    const { actor, scope } = await authorize("settings.manage");
    await updateLevel(db, actor, scope, parseId(id), levelFields(form));
    refreshSite();
  });
}

export async function deleteLevelAction(id: string): Promise<ActionResult> {
  return runAction(async () => {
    const { actor, scope } = await authorize("settings.manage");
    await deleteLevel(db, actor, scope, parseId(id));
    refreshSite();
  });
}

export async function createSubjectAction(
  _prev: ActionResult<unknown> | null,
  form: FormData,
): Promise<ActionResult<{ id: string }>> {
  return runAction(async () => {
    const { actor, scope } = await authorize("settings.manage");
    const result = await createSubject(db, actor, scope, subjectFields(form));
    refreshSite();
    return result;
  });
}

export async function updateSubjectAction(
  id: string,
  _prev: ActionResult<unknown> | null,
  form: FormData,
): Promise<ActionResult> {
  return runAction(async () => {
    const { actor, scope } = await authorize("settings.manage");
    await updateSubject(db, actor, scope, parseId(id), subjectFields(form));
    refreshSite();
  });
}

export async function deleteSubjectAction(id: string): Promise<ActionResult> {
  return runAction(async () => {
    const { actor, scope } = await authorize("settings.manage");
    await deleteSubject(db, actor, scope, parseId(id));
    refreshSite();
  });
}
