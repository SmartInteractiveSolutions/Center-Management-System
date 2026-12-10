"use server";

import { db } from "@/db/client";
import type { ActionResult } from "@/lib/action-result";
import { hasAllPermissions } from "@/lib/permissions";
import type { Actor } from "@/server/actor";
import { authorize, parseId, runAction } from "@/server/guard";
import { refreshSite } from "@/server/site/cached";
import {
  createSocialLink,
  deleteSocialLink,
  moveSocialLink,
  updateSocialLink,
} from "@/server/site/social-links";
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
    const { actor, scope } = await authorize("levels.add");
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
    const { actor, scope } = await authorize("levels.edit");
    await updateLevel(db, actor, scope, parseId(id), levelFields(form));
    refreshSite();
  });
}

export async function deleteLevelAction(id: string): Promise<ActionResult> {
  return runAction(async () => {
    const { actor, scope } = await authorize("levels.delete");
    await deleteLevel(db, actor, scope, parseId(id));
    refreshSite();
  });
}

export async function createSubjectAction(
  _prev: ActionResult<unknown> | null,
  form: FormData,
): Promise<ActionResult<{ id: string }>> {
  return runAction(async () => {
    const { actor, scope } = await authorize("levels.add");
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
    const { actor, scope } = await authorize("levels.edit");
    await updateSubject(db, actor, scope, parseId(id), subjectFields(form));
    refreshSite();
  });
}

export async function deleteSubjectAction(id: string): Promise<ActionResult> {
  return runAction(async () => {
    const { actor, scope } = await authorize("levels.delete");
    await deleteSubject(db, actor, scope, parseId(id));
    refreshSite();
  });
}

/** Owner, manager and developer: the roles that hold every permission (the service checks the same rule). */
const canManageLinks = (actor: Actor) => hasAllPermissions(actor.role);

function linkFields(form: FormData) {
  return { label: text(form, "label"), url: text(form, "url"), kind: text(form, "kind") };
}

export async function createSocialLinkAction(
  _prev: ActionResult<unknown> | null,
  form: FormData,
): Promise<ActionResult<{ id: string }>> {
  return runAction(async () => {
    const { actor } = await authorize(canManageLinks);
    const result = await createSocialLink(db, actor, linkFields(form));
    refreshSite();
    return result;
  });
}

export async function updateSocialLinkAction(
  id: string,
  _prev: ActionResult<unknown> | null,
  form: FormData,
): Promise<ActionResult> {
  return runAction(async () => {
    const { actor } = await authorize(canManageLinks);
    await updateSocialLink(db, actor, parseId(id), linkFields(form));
    refreshSite();
  });
}

export async function deleteSocialLinkAction(id: string): Promise<ActionResult> {
  return runAction(async () => {
    const { actor } = await authorize(canManageLinks);
    await deleteSocialLink(db, actor, parseId(id));
    refreshSite();
  });
}

export async function moveSocialLinkAction(id: string, direction: "up" | "down"): Promise<ActionResult> {
  return runAction(async () => {
    const { actor } = await authorize(canManageLinks);
    await moveSocialLink(db, actor, parseId(id), direction === "up" ? "up" : "down");
    refreshSite();
  });
}
