"use server";

import { db } from "@/db/client";
import type { AttendanceStatus } from "@/db/schema";
import type { ActionResult } from "@/lib/action-result";
import { canAny } from "@/lib/permissions";
import { getRegister, type Register } from "@/server/attendance/board";
import { addGuest, scanIntoSession, setMark, type ScanResult } from "@/server/attendance/marks";
import { closeSession, openSession, reopenSession } from "@/server/attendance/sessions";
import { authorize, parseId, runAction, runQuery } from "@/server/guard";

// The attendance screens' actions (spec 2026-12-14-attendance-design §5.3). The services check
// permissions and the one-branch rule themselves; each action guards too. The take screen's
// actions (scan, guest, mark, register) don't revalidate: the screen keeps its own register,
// and re-rendering the page on every scan would slow the desk down.

/** Opens today's session of a group, or returns the one already there. */
export async function openSessionAction(groupId: string): Promise<ActionResult<{ sessionId: string }>> {
  return runAction(async () => {
    const { actor, scope } = await authorize("attendance.add");
    return openSession(db, actor, scope, parseId(groupId));
  });
}

/** One scan into the session: one round trip that reads the card, decides and writes. */
export async function scanAction(sessionId: string, raw: string): Promise<ActionResult<ScanResult>> {
  return runQuery(async () => {
    const { actor, scope } = await authorize("attendance.add");
    return scanIntoSession(db, actor, scope, parseId(sessionId), raw);
  });
}

/** Adds the student the last scan found outside the group, as a guest. */
export async function addGuestAction(sessionId: string, studentId: string): Promise<ActionResult<ScanResult>> {
  return runQuery(async () => {
    const { actor, scope } = await authorize("attendance.add");
    return addGuest(db, actor, scope, parseId(sessionId), parseId(studentId));
  });
}

/** A row's button: present, late, excused or absent (`add` while open, `edit` after close). */
export async function setMarkAction(
  sessionId: string,
  studentId: string,
  status: AttendanceStatus,
): Promise<ActionResult> {
  return runQuery(async () => {
    const { actor, scope } = await authorize((a) => canAny(a, ["attendance.add", "attendance.edit"]));
    await setMark(db, actor, scope, parseId(sessionId), parseId(studentId), status);
  });
}

/** Closes the session: the rest of the roster is marked absent. */
export async function closeSessionAction(sessionId: string): Promise<ActionResult<{ markedAbsent: number }>> {
  return runAction(async () => {
    const { actor, scope } = await authorize("attendance.add");
    return closeSession(db, actor, scope, parseId(sessionId));
  });
}

/** Reopens a closed session, on its own day only. */
export async function reopenSessionAction(sessionId: string): Promise<ActionResult> {
  return runAction(async () => {
    const { actor, scope } = await authorize("attendance.edit");
    await reopenSession(db, actor, scope, parseId(sessionId));
  });
}

/** The session's register, for the take screen's refresh while it is open. Read-only. */
export async function registerAction(sessionId: string): Promise<ActionResult<Register>> {
  return runQuery(async () => {
    const { actor, scope } = await authorize((a) => canAny(a, ["attendance.add", "attendance.view"]));
    return getRegister(db, actor, scope, parseId(sessionId));
  });
}
