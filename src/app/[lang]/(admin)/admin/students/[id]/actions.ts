"use server";

import { db } from "@/db/client";
import type { ActionResult } from "@/lib/action-result";
import { NotFoundError } from "@/lib/errors";
import { can } from "@/lib/permissions";
import { auth } from "@/server/auth";
import { authorize, parseId, runAction, runQuery } from "@/server/guard";
import {
  assignNewCard,
  getStudentCardPrintData,
  lookupCardForStudent,
  reprintRecorded,
  type BatchPrintData,
  type CardLookup,
} from "@/server/students/cards";
import {
  createParentLogin,
  createStudentLogin,
  resetLinkedLoginPassword,
  setLinkedLoginActive,
  type LoginActiveOutcome,
  type LoginKind,
} from "@/server/students/logins";
import { deleteStudent, setStudentActive, studentInputFromForm, updateStudent } from "@/server/students/students";

// The student profile: edit, deactivate and delete; the lost card (reprint, a new card); and
// the student's and parent's logins, which the parent page uses too. A password goes in and
// never comes back: the browser shows the one it sent.

/** A text field of the form, or undefined when it is missing or not text. */
function text(form: FormData, name: string): string | undefined {
  const v = form.get(name);
  return typeof v === "string" ? v : undefined;
}

/** The student's details and parent link (field names: `studentInputFromForm`). The ID never changes. */
export async function updateStudentAction(
  id: string,
  _prev: ActionResult<unknown> | null,
  form: FormData,
): Promise<ActionResult> {
  return runAction(async () => {
    const { actor, scope } = await authorize("students.edit");
    await updateStudent(db, actor, scope, parseId(id), studentInputFromForm(form));
  });
}

/** Deactivating ends the open enrolments today; reactivating doesn't bring them back. */
export async function setStudentActiveAction(id: string, active: boolean): Promise<ActionResult> {
  return runAction(async () => {
    const { actor, scope } = await authorize("students.edit");
    await setStudentActive(db, actor, scope, parseId(id), active === true);
  });
}

export async function deleteStudentAction(id: string): Promise<ActionResult> {
  return runAction(async () => {
    const { actor, scope } = await authorize("students.delete");
    await deleteStudent(db, actor, scope, parseId(id));
  });
}

/** The scanned code, capped: a scan is a dozen characters, so anything longer is no code. */
const scanText = (raw: unknown) => (typeof raw === "string" ? raw.slice(0, 40) : "");

/**
 * «اربط كارت جديد», before it asks to confirm: what the scanned card is, in the student's own
 * branch. Read-only: no refresh, so a scan stays fast.
 */
export async function lookupNewCardAction(studentId: string, raw: string): Promise<ActionResult<CardLookup>> {
  return runQuery(async () => {
    const { actor, scope } = await authorize("students.edit");
    return lookupCardForStudent(db, actor, scope, parseId(studentId), scanText(raw));
  });
}

/** «اربط كارت جديد»: the scanned blank card replaces the student's lost one. */
export async function assignNewCardAction(
  studentId: string,
  raw: string,
): Promise<ActionResult<{ from: string | null; to: string }>> {
  return runAction(async () => {
    const { actor, scope } = await authorize("students.edit");
    return assignNewCard(db, actor, scope, parseId(studentId), scanText(raw));
  });
}

/** What the browser needs to reprint the student's current card. Read-only: no refresh. */
export async function getStudentCardPrintDataAction(
  studentId: string,
): Promise<ActionResult<BatchPrintData & { code: string }>> {
  return runQuery(async () => {
    const { actor, scope } = await authorize("students.edit");
    return getStudentCardPrintData(db, actor, scope, parseId(studentId));
  });
}

/** Records a reprint, once the browser has built the file. */
export async function reprintRecordedAction(studentId: string): Promise<ActionResult> {
  return runAction(async () => {
    const { actor, scope } = await authorize("students.edit");
    await reprintRecorded(db, actor, scope, parseId(studentId));
  });
}

/** A login kind from the browser; anything else reads as not found. */
function parseKind(raw: unknown): LoginKind {
  if (raw !== "student" && raw !== "parent") throw new NotFoundError();
  return raw;
}

/** Signed in, an admin, and allowed to manage this kind of login. */
function authorizeLogin(kind: LoginKind) {
  return authorize((a) => can(a, kind === "student" ? "students.edit" : "parents.edit"));
}

/** «اعمل حساب»: the form's `password`. Only the username comes back. */
export async function createLinkedLoginAction(
  kind: LoginKind,
  id: string,
  _prev: ActionResult<unknown> | null,
  form: FormData,
): Promise<ActionResult<{ username: string }>> {
  return runAction(async () => {
    const k = parseKind(kind);
    const { actor, scope } = await authorizeLogin(k);
    const create = k === "student" ? createStudentLogin : createParentLogin;
    return create(db, auth, actor, scope, parseId(id), { password: text(form, "password") });
  });
}

/** A new password (the form's `password`); the login is signed out everywhere. */
export async function resetLinkedLoginPasswordAction(
  kind: LoginKind,
  id: string,
  _prev: ActionResult<unknown> | null,
  form: FormData,
): Promise<ActionResult> {
  return runAction(async () => {
    const k = parseKind(kind);
    const { actor, scope } = await authorizeLogin(k);
    await resetLinkedLoginPassword(db, auth, actor, scope, k, parseId(id), { password: text(form, "password") });
  });
}

/** `bannedElsewhere`: a deactivation that changed nothing, as the login is already banned for another reason. */
export async function setLinkedLoginActiveAction(
  kind: LoginKind,
  id: string,
  active: boolean,
): Promise<ActionResult<LoginActiveOutcome>> {
  return runAction(async () => {
    const k = parseKind(kind);
    const { actor, scope } = await authorizeLogin(k);
    return setLinkedLoginActive(db, actor, scope, k, parseId(id), active === true);
  });
}
