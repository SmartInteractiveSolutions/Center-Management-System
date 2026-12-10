"use server";

import { db } from "@/db/client";
import type { ActionResult } from "@/lib/action-result";
import { authorize, parseId, runAction, runQuery } from "@/server/guard";
import {
  endEnrollment,
  enrollStudent,
  feeOverrideFromPounds,
  setEnrollmentFee,
} from "@/server/students/enrollments";
import { enrolCandidates, type EnrolCandidate } from "@/server/students/student-reads";

// The group page's «الطلاب» tab: «ضيف طالب» (search, then enrol), and each row's fee and «إنهاء».

/** A text field of the form, or undefined when it is missing or not text. */
function text(form: FormData, name: string): string | undefined {
  const v = form.get(name);
  return typeof v === "string" ? v : undefined;
}

/** The «ضيف طالب» search: the group's branch's active students by ID or name. Read-only: no refresh. */
export async function enrolCandidatesAction(groupId: string, q: string): Promise<ActionResult<EnrolCandidate[]>> {
  return runQuery(async () => {
    const { actor, scope } = await authorize("students.edit");
    return enrolCandidates(db, actor, scope, parseId(groupId), typeof q === "string" ? q.slice(0, 80) : "");
  });
}

/** Enrols the picked student; the form has `startDate` (empty: today) and `monthlyFeeOverride` in pounds. */
export async function enrollStudentAction(
  groupId: string,
  studentId: string,
  _prev: ActionResult<unknown> | null,
  form: FormData,
): Promise<ActionResult<{ id: string }>> {
  return runAction(async () => {
    const { actor, scope } = await authorize("students.edit");
    return enrollStudent(db, actor, scope, parseId(studentId), {
      groupId: parseId(groupId),
      startDate: text(form, "startDate"),
      monthlyFeeOverride: feeOverrideFromPounds(text(form, "monthlyFeeOverride")),
    });
  });
}

/** Ends the enrolment today. */
export async function endEnrollmentAction(enrollmentId: string): Promise<ActionResult> {
  return runAction(async () => {
    const { actor, scope } = await authorize("students.edit");
    await endEnrollment(db, actor, scope, parseId(enrollmentId), {});
  });
}

/** The form's `monthlyFeeOverride` is in pounds; empty clears the override. */
export async function setEnrollmentFeeAction(
  enrollmentId: string,
  _prev: ActionResult<unknown> | null,
  form: FormData,
): Promise<ActionResult> {
  return runAction(async () => {
    const { actor, scope } = await authorize("students.edit");
    await setEnrollmentFee(db, actor, scope, parseId(enrollmentId), {
      monthlyFeeOverride: feeOverrideFromPounds(text(form, "monthlyFeeOverride")),
    });
  });
}
