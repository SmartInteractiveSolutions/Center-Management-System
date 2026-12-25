"use server";

import { db } from "@/db/client";
import type { ActionResult } from "@/lib/action-result";
import { canAny } from "@/lib/permissions";
import {
  createExam,
  deleteExam,
  saveGrades,
  updateExam,
  type ExamInput,
  type GradeEntry,
} from "@/server/exams/exams";
import { authorize, parseId, runAction } from "@/server/guard";

// Exams' actions. The services check the permission, the one-branch rule and every field
// themselves; each action guards too.

export async function createExamAction(input: ExamInput & { groupId: string }): Promise<ActionResult<{ id: string }>> {
  return runAction(async () => {
    const { actor, scope } = await authorize("exams.add");
    return createExam(db, actor, scope, input);
  });
}

export async function updateExamAction(id: string, input: ExamInput): Promise<ActionResult> {
  return runAction(async () => {
    const { actor, scope } = await authorize("exams.edit");
    await updateExam(db, actor, scope, parseId(id), input);
  });
}

export async function deleteExamAction(id: string): Promise<ActionResult> {
  return runAction(async () => {
    const { actor, scope } = await authorize("exams.delete");
    await deleteExam(db, actor, scope, parseId(id));
  });
}

/** Saves the results that were changed on the sheet; saving the same again is harmless. */
export async function saveGradesAction(id: string, entries: GradeEntry[]): Promise<ActionResult<{ changed: number }>> {
  return runAction(async () => {
    const { actor, scope } = await authorize((a) => canAny(a, ["exams.add", "exams.edit"]));
    return saveGrades(db, actor, scope, parseId(id), entries);
  });
}
