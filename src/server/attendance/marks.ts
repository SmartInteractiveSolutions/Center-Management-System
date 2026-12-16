import { and, eq } from "drizzle-orm";
import { attendance, groups, students, type AttendanceMethod, type AttendanceStatus } from "@/db/schema";
import type { Db, Executor } from "@/db/types";
import { scanStatus } from "@/lib/attendance/time";
import { cairoDate } from "@/lib/cairo-today";
import { ForbiddenError, NotFoundError, ValidationError } from "@/lib/errors";
import { can, canAny, requirePermission } from "@/lib/permissions";
import { recordActivity } from "../activity";
import type { Actor } from "../actor";
import { owesByStudent } from "../payments/ledger";
import { isUuid, requireWriteCenter, type CenterScope } from "../scope";
import { readCardInBranch, type CardLookup } from "../students/cards";
import { notHiddenStudent } from "../students/visible";
import { lockSession, sessionRoster, type LockedSession } from "./sessions";

// Scans, guests and marks (spec 2026-12-14-attendance-design §5.3, §5.4, §5.7). Every write
// locks the session row first (`FOR UPDATE`, as closing does) and checks, under that lock,
// that the session is still open and is today's (Cairo): a scan never lands after a close or
// on a stale day. One row per student per session; a scan writes a new row or upgrades the
// absent row closing wrote, and any other row answers "already". Scans and manual marks
// before close are not logged (the row keeps who and when); guests and changes after close are.

export type ScanStudent = { id: string; name: string; code: string };

export type RefusalReason = "invalid" | "otherBranch" | "unknown" | "blank" | "lost" | "term" | "deleted" | "inactive";

/** Where a scanned student stands in the session; the scan's answer adds what they owe. */
type MarkOutcome =
  | { kind: "marked"; status: "present" | "late"; guest: boolean; student: ScanStudent }
  | { kind: "already"; status: AttendanceStatus; markedAt: string; student: ScanStudent }
  | { kind: "notInGroup"; student: ScanStudent };

export type ScanResult =
  /** `owes` is «عليه» in piasters: null when it is 0 or the actor lacks `payments.view`. */
  | (MarkOutcome & { owes: number | null })
  | { kind: "refused"; reason: RefusalReason; studentName: string | null; currentCode: string | null }
  | { kind: "closed" };

const STATUSES: ReadonlySet<string> = new Set<AttendanceStatus>(["present", "late", "absent", "excused"]);

/** A refused scan: why, and (for a known card) whose it was and the card that replaced it. */
export type Refusal = Extract<ScanResult, { kind: "refused" }>;

const refused = (reason: RefusalReason, studentName: string | null = null, currentCode: string | null = null): Refusal => ({
  kind: "refused",
  reason,
  studentName,
  currentCode,
});

/** Open and today's (Cairo): a stale day's session still open before the cron runs is not. */
const openToday = (s: LockedSession, now: Date) => s.closedAt === null && s.date === cairoDate(now);

/**
 * Why a card can't mark anyone (`readCard`'s kinds as they are, §5.7); an active card here is a
 * deleted student's. The collect screen refuses cards for the same reasons.
 */
export function cardRefusal(card: CardLookup): Refusal {
  switch (card.kind) {
    case "invalid":
    case "otherBranch":
    case "unknown":
    case "blank":
      return refused(card.kind);
    case "retired":
      return card.reason === "lost"
        ? refused("lost", card.studentName, card.currentCode)
        : refused("term", card.studentName);
    case "active":
      return refused("deleted", card.studentName);
  }
}

async function rowOf(ex: Executor, s: LockedSession, studentId: string) {
  const [row] = await ex
    .select({ status: attendance.status, method: attendance.method, guest: attendance.guest, markedAt: attendance.markedAt })
    .from(attendance)
    .where(
      and(eq(attendance.sessionId, s.id), eq(attendance.studentId, studentId), eq(attendance.centerId, s.centerId)),
    );
  return row ?? null;
}

async function onRoster(ex: Executor, s: LockedSession, studentId: string): Promise<boolean> {
  const roster = await sessionRoster(ex, s.centerId, s.groupId, s.date);
  return roster.some((r) => r.studentId === studentId);
}

async function already(ex: Executor, s: LockedSession, student: ScanStudent): Promise<MarkOutcome> {
  const row = await rowOf(ex, s, student.id);
  // Unreachable: a write found the row, and the session lock keeps it.
  if (!row) throw new NotFoundError();
  return { kind: "already", status: row.status, markedAt: row.markedAt.toISOString(), student };
}

/**
 * Marks `student` as a scan does (status by the group's start time): a new row, or the upgrade
 * of the absent row closing wrote (§5.7). Any other row answers `already` and is not touched.
 * A student with no row who is off the roster is `notInGroup`, unless `asGuest`, which writes
 * a guest row. The write is `ON CONFLICT … DO UPDATE … WHERE method = 'close'`: no row back
 * means another row stands, read again for its status and time.
 */
async function markAsScan(
  ex: Executor,
  actor: Actor,
  s: LockedSession,
  student: ScanStudent,
  asGuest: boolean,
  now: Date,
): Promise<MarkOutcome> {
  const existing = await rowOf(ex, s, student.id);
  if (existing && existing.method !== "close") return already(ex, s, student);
  let guest = false;
  if (!existing && !(await onRoster(ex, s, student.id))) {
    if (!asGuest) return { kind: "notInGroup", student };
    guest = true;
  }

  const [g] = await ex
    .select({ startTime: groups.startTime })
    .from(groups)
    .where(and(eq(groups.id, s.groupId), eq(groups.centerId, s.centerId)));
  if (!g) throw new NotFoundError();
  const status = scanStatus(g.startTime, now);
  const method: AttendanceMethod = "scan";

  const [written] = await ex
    .insert(attendance)
    .values({
      centerId: s.centerId,
      sessionId: s.id,
      studentId: student.id,
      status,
      method,
      guest,
      markedBy: actor.userId,
      markedAt: now,
    })
    .onConflictDoUpdate({
      target: [attendance.sessionId, attendance.studentId],
      // The row closing wrote keeps its `guest` (false): only status, method and who/when change.
      set: { status, method, markedBy: actor.userId, markedAt: now },
      setWhere: eq(attendance.method, "close"),
    })
    .returning({ guest: attendance.guest });
  if (!written) return already(ex, s, student);
  return { kind: "marked", status, guest: written.guest, student };
}

/**
 * The answer with what the student owes (spec 2026-12-14-payments-design §5.9): one more query
 * in the scan's transaction, none without `payments.view`. It only informs: who may be marked
 * was already decided.
 */
async function withOwes(ex: Executor, actor: Actor, s: LockedSession, result: MarkOutcome, now: Date) {
  if (!can(actor, "payments.view")) return { ...result, owes: null };
  const owes = await owesByStudent(ex, s.centerId, [result.student.id], cairoDate(now));
  return { ...result, owes: owes.get(result.student.id) ?? null };
}

/**
 * One scan at the take screen (`attendance.add`, one branch): reads the card in the session's
 * branch and marks its student (§5.3). Closed, or not today's: `closed`, nothing read or written.
 * Refused cards say why (a lost card with the code that replaced it); an inactive student is
 * refused too. Another branch's session is not found.
 */
export async function scanIntoSession(
  db: Db,
  actor: Actor,
  scope: CenterScope,
  sessionId: string,
  raw: unknown,
  now: Date = new Date(),
): Promise<ScanResult> {
  requirePermission(actor, "attendance.add");
  const centerId = requireWriteCenter(scope);
  return db.transaction(async (tx) => {
    const s = await lockSession(tx, centerId, sessionId);
    if (!openToday(s, now)) return { kind: "closed" };

    const card = await readCardInBranch(tx, centerId, raw);
    if (card.kind !== "active" || card.deleted) return cardRefusal(card);

    const [st] = await tx
      .select({ status: students.status })
      .from(students)
      .where(and(eq(students.id, card.studentId), eq(students.centerId, centerId)));
    if (!st) return refused("unknown");
    if (st.status !== "active") return refused("inactive", card.studentName);

    const student = { id: card.studentId, name: card.studentName, code: card.studentCode };
    return withOwes(tx, actor, s, await markAsScan(tx, actor, s, student, false, now), now);
  });
}

/**
 * Adds a student of the branch who is not on the roster as a guest (`attendance.add`), from the
 * "not in this group" banner: `marked` with `guest: true`, status by the start time as a scan;
 * `already` when they have a row. A roster student is marked as a scan would (not a guest).
 * Closed or not today's: `closed`. A deleted or inactive student is refused; one missing,
 * hidden by a clean-up or of another branch is not found. Records `attendance.guest`.
 */
export async function addGuest(
  db: Db,
  actor: Actor,
  scope: CenterScope,
  sessionId: string,
  studentId: string,
  now: Date = new Date(),
): Promise<ScanResult> {
  requirePermission(actor, "attendance.add");
  const centerId = requireWriteCenter(scope);
  if (!isUuid(studentId)) throw new NotFoundError();
  return db.transaction(async (tx) => {
    const s = await lockSession(tx, centerId, sessionId);
    if (!openToday(s, now)) return { kind: "closed" };

    const [row] = await tx
      .select({ id: students.id, name: students.fullName, code: students.code, status: students.status, deletedAt: students.deletedAt })
      .from(students)
      .where(and(eq(students.id, studentId), eq(students.centerId, centerId), notHiddenStudent()));
    if (!row) throw new NotFoundError();
    if (row.deletedAt !== null) return refused("deleted", row.name);
    if (row.status !== "active") return refused("inactive", row.name);

    const result = await markAsScan(tx, actor, s, { id: row.id, name: row.name, code: row.code }, true, now);
    if (result.kind === "marked" && result.guest) {
      await recordActivity(tx, {
        actor,
        centerId,
        action: "attendance.guest",
        entity: "class_session",
        entityId: s.id,
        details: { studentId: row.id, code: row.code, groupId: s.groupId, date: s.date, status: result.status },
      });
    }
    return withOwes(tx, actor, s, result, now);
  });
}

/**
 * Sets a student's mark by hand. Open session (`attendance.add`, today's only, else
 * `sessionClosed`): the student must be on the roster or already have a row (else not found);
 * the row is written or overwritten with `method manual` (a guest row stays a guest), not
 * logged. Closed session (`attendance.edit`, any day): the row must exist (adding needs a
 * reopen); it changes to `status`, `method manual`, and `attendance.change` records
 * `{ from, to }`; the same status again changes nothing. A student hidden by a clean-up is
 * not found.
 */
export async function setMark(
  db: Db,
  actor: Actor,
  scope: CenterScope,
  sessionId: string,
  studentId: string,
  status: AttendanceStatus,
  now: Date = new Date(),
): Promise<void> {
  if (!canAny(actor, ["attendance.add", "attendance.edit"])) throw new ForbiddenError();
  const centerId = requireWriteCenter(scope);
  if (typeof status !== "string" || !STATUSES.has(status)) throw new ValidationError("invalid");
  if (!isUuid(studentId)) throw new NotFoundError();
  await db.transaction(async (tx) => {
    const s = await lockSession(tx, centerId, sessionId);
    const [student] = await tx
      .select({ id: students.id, code: students.code })
      .from(students)
      .where(and(eq(students.id, studentId), eq(students.centerId, centerId), notHiddenStudent()));
    if (!student) throw new NotFoundError();
    const existing = await rowOf(tx, s, student.id);

    if (s.closedAt === null) {
      requirePermission(actor, "attendance.add");
      if (s.date !== cairoDate(now)) throw new ValidationError("sessionClosed");
      if (!existing && !(await onRoster(tx, s, student.id))) throw new NotFoundError();
      const set = { status, method: "manual" as const, markedBy: actor.userId, markedAt: now };
      await tx
        .insert(attendance)
        .values({ centerId, sessionId: s.id, studentId: student.id, guest: false, ...set })
        .onConflictDoUpdate({ target: [attendance.sessionId, attendance.studentId], set });
      return;
    }

    requirePermission(actor, "attendance.edit");
    if (!existing) throw new NotFoundError();
    if (existing.status === status) return;
    await tx
      .update(attendance)
      .set({ status, method: "manual", markedBy: actor.userId, markedAt: now })
      .where(
        and(eq(attendance.sessionId, s.id), eq(attendance.studentId, student.id), eq(attendance.centerId, centerId)),
      );
    await recordActivity(tx, {
      actor,
      centerId,
      action: "attendance.change",
      entity: "class_session",
      entityId: s.id,
      details: { studentId: student.id, code: student.code, groupId: s.groupId, date: s.date, from: existing.status, to: status },
    });
  });
}
