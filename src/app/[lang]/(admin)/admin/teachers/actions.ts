"use server";

import { db } from "@/db/client";
import type { ActionResult } from "@/lib/action-result";
import { requirePermission } from "@/lib/permissions";
import { authorize, parseId, runAction } from "@/server/guard";
import { refreshSite } from "@/server/site/cached";
import { checkTeacherPhoto, removeTeacherPhoto, setTeacherPhoto } from "@/server/setup/teacher-photos";
import { createTeacher, deleteTeacher, setTeacherActive, updateTeacher } from "@/server/setup/teachers";

/** A text field of the form, or undefined when it is missing or not text. */
function text(form: FormData, name: string): string | undefined {
  const v = form.get(name);
  return typeof v === "string" ? v : undefined;
}

function teacherFields(form: FormData) {
  return {
    name: text(form, "name"),
    nameEn: text(form, "nameEn"),
    phone: text(form, "phone"),
    bio: text(form, "bio"),
    bioEn: text(form, "bioEn"),
    showOnWebsite: text(form, "showOnWebsite") === "true",
    subjectIds: form.getAll("subjectIds").filter((v): v is string => typeof v === "string"),
  };
}

/** The chosen photo as bytes, or null when none (or an empty file) was sent: "no change". */
async function chosenPhoto(form: FormData): Promise<{ bytes: Uint8Array; size: number } | null> {
  const file = form.get("photo");
  if (!(file instanceof File) || file.size === 0) return null;
  const bytes = new Uint8Array(await file.arrayBuffer());
  return { bytes, size: bytes.byteLength };
}

export async function createTeacherAction(
  _prev: ActionResult<unknown> | null,
  form: FormData,
): Promise<ActionResult<{ id: string }>> {
  return runAction(async () => {
    const { actor, scope } = await authorize("teachers.add");
    const photo = await chosenPhoto(form);
    if (photo) {
      // Fail before anything is created: storing the photo needs teachers.edit.
      requirePermission(actor, "teachers.edit");
      checkTeacherPhoto(photo);
    }
    const created = await createTeacher(db, actor, scope, teacherFields(form));
    try {
      if (photo) await setTeacherPhoto(db, actor, scope, created.id, photo);
    } finally {
      refreshSite(); // the teacher row is written even if the photo step failed
    }
    return created;
  });
}

export async function updateTeacherAction(
  id: string,
  _prev: ActionResult<unknown> | null,
  form: FormData,
): Promise<ActionResult> {
  return runAction(async () => {
    const { actor, scope } = await authorize("teachers.edit");
    const teacherId = parseId(id);
    const photo = await chosenPhoto(form);
    if (photo) checkTeacherPhoto(photo);
    await updateTeacher(db, actor, scope, teacherId, teacherFields(form));
    try {
      if (photo) await setTeacherPhoto(db, actor, scope, teacherId, photo);
      else if (text(form, "removePhoto") === "true") await removeTeacherPhoto(db, actor, scope, teacherId);
    } finally {
      refreshSite(); // the teacher row is written even if the photo step failed
    }
  });
}

export async function setTeacherActiveAction(id: string, active: boolean): Promise<ActionResult> {
  return runAction(async () => {
    const { actor, scope } = await authorize("teachers.edit");
    await setTeacherActive(db, actor, scope, parseId(id), active === true);
    refreshSite();
  });
}

export async function deleteTeacherAction(id: string): Promise<ActionResult> {
  return runAction(async () => {
    const { actor, scope } = await authorize("teachers.delete");
    await deleteTeacher(db, actor, scope, parseId(id));
    refreshSite();
  });
}
