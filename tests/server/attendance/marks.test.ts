import { and, eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import {
  activityLog,
  attendance,
  charges,
  classSessions,
  enrollments,
  studentCards,
  students,
  termCleanups,
} from "@/db/schema";
import type { AttendanceMethod, AttendanceStatus } from "@/db/schema";
import { ForbiddenError, NotFoundError, ValidationError } from "@/lib/errors";
import type { Actor } from "@/server/actor";
import type { CenterScope } from "@/server/scope";
import { addGuest, scanIntoSession, setMark } from "@/server/attendance/marks";
import { closeSession, openSession, reopenSession } from "@/server/attendance/sessions";
import { createFixture, makeActor, makeBatch, makeGroup, makeStudent, type Fixture } from "../../helpers/fixtures";
import { testScope } from "../../helpers/scope";

// Saturday 19 December 2026 in Cairo (UTC+2 in winter); the fixture groups start at 15:00.
const NOW = new Date("2026-12-19T13:10:00Z"); // 15:10
const AT_15_00 = new Date("2026-12-19T13:15:00Z"); // 15:15:00, still present
const AT_15_01 = new Date("2026-12-19T13:15:01Z"); // 15:15:01, late
const LATER = new Date("2026-12-19T13:40:00Z");
const JUST_AFTER_MIDNIGHT = new Date("2026-12-19T22:05:00Z"); // 00:05 on the 20th
const TODAY = "2026-12-19";

let fx: Fixture;
let owner: Actor;
let adder: Actor;
let editor: Actor;
let viewer: Actor;
let miami: CenterScope;
let seouf: CenterScope;
let all: CenterScope;

beforeAll(async () => {
  fx = await createFixture();
  owner = await makeActor(fx, { role: "owner", username: "owner1" });
  adder = await makeActor(fx, {
    role: "staff",
    center: "miami",
    username: "madder",
    permissions: ["attendance.view", "attendance.add"],
  });
  editor = await makeActor(fx, {
    role: "staff",
    center: "miami",
    username: "meditor",
    permissions: ["attendance.view", "attendance.add", "attendance.edit"],
  });
  viewer = await makeActor(fx, { role: "staff", center: "miami", username: "mviewer", permissions: ["attendance.view"] });
  miami = await testScope(fx, fx.miamiId);
  seouf = await testScope(fx, fx.seoufId);
  all = await testScope(fx, "all");
});

async function failure(p: Promise<unknown>) {
  const err = await p.then(() => null, (e: unknown) => e);
  expect(err).not.toBeNull();
  return err;
}

/** A Miami group with `n` students enrolled since the start of the month, and today's open session. */
async function openWith(n: number, name = "طالب") {
  const group = await makeGroup(fx, "miami");
  const kids = [];
  for (let i = 0; i < n; i++) {
    const s = await makeStudent(fx, "miami", { name: `${name} ${i}` });
    await fx.db
      .insert(enrollments)
      .values({ centerId: fx.miamiId, groupId: group.id, studentId: s.id, startDate: "2026-12-01" });
    kids.push(s);
  }
  const { sessionId } = await openSession(fx.db, adder, miami, group.id, NOW);
  return { group, kids, sessionId };
}

async function rowsOf(sessionId: string) {
  return fx.db.select().from(attendance).where(eq(attendance.sessionId, sessionId));
}

async function rowOf(sessionId: string, studentId: string) {
  const [row] = await fx.db
    .select()
    .from(attendance)
    .where(and(eq(attendance.sessionId, sessionId), eq(attendance.studentId, studentId)));
  return row;
}

async function mark(
  sessionId: string,
  studentId: string,
  status: AttendanceStatus,
  method: AttendanceMethod,
  markedAt = new Date("2026-12-19T13:05:00Z"),
) {
  await fx.db
    .insert(attendance)
    .values({ centerId: fx.miamiId, sessionId, studentId, status, method, markedAt });
}

async function logs(entityId: string, action: string) {
  return fx.db
    .select()
    .from(activityLog)
    .where(and(eq(activityLog.entityId, entityId), eq(activityLog.action, action)));
}

describe("scanIntoSession", () => {
  it("marks a roster student present (method scan) and does not log the scan", async () => {
    const { kids, sessionId } = await openWith(1, "حاضر");
    const [kid] = kids;
    expect(await scanIntoSession(fx.db, adder, miami, sessionId, kid.code, NOW)).toEqual({
      kind: "marked",
      status: "present",
      guest: false,
      student: { id: kid.id, name: "حاضر 0", code: kid.code },
      owes: null,
    });
    expect(await rowOf(sessionId, kid.id)).toMatchObject({
      status: "present",
      method: "scan",
      guest: false,
      markedBy: adder.userId,
      centerId: fx.miamiId,
    });
    expect((await rowOf(sessionId, kid.id)).markedAt.toISOString()).toBe(NOW.toISOString());
    const scanLogs = await fx.db.select().from(activityLog).where(eq(activityLog.entityId, sessionId));
    expect(scanLogs.map((l) => l.action)).toEqual(["attendance.open"]);
  });

  it("exactly 15:00 after start is present; 15:01 after is late", async () => {
    const { kids, sessionId } = await openWith(2);
    expect(await scanIntoSession(fx.db, adder, miami, sessionId, kids[0].code, AT_15_00)).toMatchObject({
      kind: "marked",
      status: "present",
    });
    expect(await scanIntoSession(fx.db, adder, miami, sessionId, kids[1].code, AT_15_01)).toMatchObject({
      kind: "marked",
      status: "late",
    });
    expect(await rowOf(sessionId, kids[1].id)).toMatchObject({ status: "late", method: "scan" });
  });

  it("a second scan answers already with the first time and changes nothing", async () => {
    const { kids, sessionId } = await openWith(1, "مكرر");
    const [kid] = kids;
    await scanIntoSession(fx.db, adder, miami, sessionId, kid.code, NOW);
    expect(await scanIntoSession(fx.db, editor, miami, sessionId, kid.code, LATER)).toEqual({
      kind: "already",
      status: "present",
      markedAt: NOW.toISOString(),
      student: { id: kid.id, name: "مكرر 0", code: kid.code },
      owes: null,
    });
    expect(await rowsOf(sessionId)).toHaveLength(1);
    expect(await rowOf(sessionId, kid.id)).toMatchObject({ status: "present", markedBy: adder.userId });
  });

  it("upgrades a row written by closing to a scan (reopened session)", async () => {
    const { kids, sessionId } = await openWith(1);
    const [kid] = kids;
    await closeSession(fx.db, adder, miami, sessionId, NOW);
    await reopenSession(fx.db, editor, miami, sessionId, NOW);
    expect(await rowOf(sessionId, kid.id)).toMatchObject({ status: "absent", method: "close" });

    expect(await scanIntoSession(fx.db, adder, miami, sessionId, kid.code, LATER)).toMatchObject({
      kind: "marked",
      status: "late",
      guest: false,
    });
    const row = await rowOf(sessionId, kid.id);
    expect(row).toMatchObject({ status: "late", method: "scan", markedBy: adder.userId });
    expect(row.markedAt.toISOString()).toBe(LATER.toISOString());
    expect(await rowsOf(sessionId)).toHaveLength(1);
  });

  it("a row set by hand (excused) answers already and is unchanged", async () => {
    const { kids, sessionId } = await openWith(1);
    const [kid] = kids;
    await mark(sessionId, kid.id, "excused", "manual");
    expect(await scanIntoSession(fx.db, adder, miami, sessionId, kid.code, NOW)).toMatchObject({
      kind: "already",
      status: "excused",
      markedAt: "2026-12-19T13:05:00.000Z",
    });
    expect(await rowOf(sessionId, kid.id)).toMatchObject({ status: "excused", method: "manual" });
  });

  it("an active branch student not on the roster is notInGroup with no row; addGuest marks them a guest", async () => {
    const { sessionId } = await openWith(1);
    const visitor = await makeStudent(fx, "miami", { name: "زائر" });
    expect(await scanIntoSession(fx.db, adder, miami, sessionId, visitor.code, NOW)).toEqual({
      kind: "notInGroup",
      student: { id: visitor.id, name: "زائر", code: visitor.code },
      owes: null,
    });
    expect(await rowOf(sessionId, visitor.id)).toBeUndefined();

    expect(await addGuest(fx.db, adder, miami, sessionId, visitor.id, AT_15_01)).toEqual({
      kind: "marked",
      status: "late",
      guest: true,
      student: { id: visitor.id, name: "زائر", code: visitor.code },
      owes: null,
    });
    expect(await rowOf(sessionId, visitor.id)).toMatchObject({ status: "late", guest: true, markedBy: adder.userId });
    const guestLogs = await logs(sessionId, "attendance.guest");
    expect(guestLogs).toHaveLength(1);
    expect(guestLogs[0]).toMatchObject({ entity: "class_session", userId: adder.userId, centerId: fx.miamiId });
    expect(guestLogs[0].details).toMatchObject({ studentId: visitor.id, status: "late" });

    // A second guest add, or a scan, answers already; nothing more is logged.
    expect(await addGuest(fx.db, adder, miami, sessionId, visitor.id, LATER)).toMatchObject({
      kind: "already",
      status: "late",
      markedAt: AT_15_01.toISOString(),
    });
    expect(await scanIntoSession(fx.db, adder, miami, sessionId, visitor.code, LATER)).toMatchObject({
      kind: "already",
    });
    expect(await logs(sessionId, "attendance.guest")).toHaveLength(1);
  });

  it("refuses invalid, otherBranch, unknown and blank cards with no student", async () => {
    const { sessionId } = await openWith(0);
    const blank = await makeBatch(fx, "miami", 1);
    const seoufKid = await makeStudent(fx, "seouf", { name: "سري" });
    const none = { studentName: null, currentCode: null };
    expect(await scanIntoSession(fx.db, adder, miami, sessionId, "zzz", NOW)).toEqual({
      kind: "refused",
      reason: "invalid",
      ...none,
    });
    expect(await scanIntoSession(fx.db, adder, miami, sessionId, seoufKid.code, NOW)).toEqual({
      kind: "refused",
      reason: "otherBranch",
      ...none,
    });
    expect(await scanIntoSession(fx.db, adder, miami, sessionId, "M-999999", NOW)).toEqual({
      kind: "refused",
      reason: "unknown",
      ...none,
    });
    expect(await scanIntoSession(fx.db, adder, miami, sessionId, blank.codes[0], NOW)).toEqual({
      kind: "refused",
      reason: "blank",
      ...none,
    });
    expect(await rowsOf(sessionId)).toHaveLength(0);
  });

  it("refuses a lost card with the current code, a term card, a deleted and an inactive student", async () => {
    const { kids, sessionId } = await openWith(4, "مرفوض");
    const [lost, term, deleted, inactive] = kids;

    const replacement = await makeBatch(fx, "miami", 1);
    await fx.db
      .update(studentCards)
      .set({ status: "retired", retiredReason: "lost", retiredAt: new Date() })
      .where(eq(studentCards.id, lost.cardId));
    await fx.db
      .update(studentCards)
      .set({ status: "active", studentId: lost.id, assignedAt: new Date() })
      .where(eq(studentCards.code, replacement.codes[0]));
    await fx.db
      .update(studentCards)
      .set({ status: "retired", retiredReason: "term", retiredAt: new Date() })
      .where(eq(studentCards.id, term.cardId));
    await fx.db.update(students).set({ deletedAt: new Date() }).where(eq(students.id, deleted.id));
    await fx.db.update(students).set({ status: "inactive" }).where(eq(students.id, inactive.id));

    expect(await scanIntoSession(fx.db, adder, miami, sessionId, lost.code, NOW)).toEqual({
      kind: "refused",
      reason: "lost",
      studentName: "مرفوض 0",
      currentCode: replacement.codes[0],
    });
    expect(await scanIntoSession(fx.db, adder, miami, sessionId, term.code, NOW)).toEqual({
      kind: "refused",
      reason: "term",
      studentName: "مرفوض 1",
      currentCode: null,
    });
    expect(await scanIntoSession(fx.db, adder, miami, sessionId, deleted.code, NOW)).toEqual({
      kind: "refused",
      reason: "deleted",
      studentName: "مرفوض 2",
      currentCode: null,
    });
    expect(await scanIntoSession(fx.db, adder, miami, sessionId, inactive.code, NOW)).toEqual({
      kind: "refused",
      reason: "inactive",
      studentName: "مرفوض 3",
      currentCode: null,
    });
    // The replacement card scans as usual.
    expect(await scanIntoSession(fx.db, adder, miami, sessionId, replacement.codes[0], NOW)).toMatchObject({
      kind: "marked",
      student: { id: lost.id },
    });
    expect(await rowsOf(sessionId)).toHaveLength(1);
  });

  it("a student hidden by a clean-up reads as a term card with no name", async () => {
    const { kids, sessionId } = await openWith(1, "متخبي");
    const [cleanup] = await fx.db
      .insert(termCleanups)
      .values({ centerId: fx.miamiId, purgeAfter: new Date(Date.now() + 60_000) })
      .returning({ id: termCleanups.id });
    await fx.db.update(students).set({ cleanupId: cleanup.id }).where(eq(students.id, kids[0].id));
    expect(await scanIntoSession(fx.db, adder, miami, sessionId, kids[0].code, NOW)).toEqual({
      kind: "refused",
      reason: "term",
      studentName: null,
      currentCode: null,
    });
  });

  it("a closed session answers closed and writes nothing", async () => {
    const { kids, sessionId } = await openWith(2);
    await closeSession(fx.db, adder, miami, sessionId, NOW);
    expect(await scanIntoSession(fx.db, adder, miami, sessionId, kids[0].code, LATER)).toEqual({ kind: "closed" });
    expect(await rowOf(sessionId, kids[0].id)).toMatchObject({ status: "absent", method: "close" });
  });

  it("yesterday's session still open just after midnight answers closed and writes no row", async () => {
    const { kids, sessionId } = await openWith(1);
    expect(await scanIntoSession(fx.db, adder, miami, sessionId, kids[0].code, JUST_AFTER_MIDNIGHT)).toEqual({
      kind: "closed",
    });
    expect(await rowsOf(sessionId)).toHaveLength(0);
    const [s] = await fx.db.select().from(classSessions).where(eq(classSessions.id, sessionId));
    expect(s).toMatchObject({ date: TODAY, closedAt: null });
  });

  it("two scans of one card at once leave one row: one marked, one already", async () => {
    const { kids, sessionId } = await openWith(1);
    const results = await Promise.all([
      scanIntoSession(fx.db, adder, miami, sessionId, kids[0].code, NOW),
      scanIntoSession(fx.db, editor, miami, sessionId, kids[0].code, NOW),
    ]);
    expect(results.map((r) => r.kind).sort()).toEqual(["already", "marked"]);
    expect(await rowsOf(sessionId)).toHaveLength(1);
  });

  it("needs attendance.add and one branch; another branch's session is not found", async () => {
    const { kids, sessionId } = await openWith(1);
    expect(await failure(scanIntoSession(fx.db, viewer, miami, sessionId, kids[0].code, NOW))).toBeInstanceOf(
      ForbiddenError,
    );
    const err = await failure(scanIntoSession(fx.db, owner, all, sessionId, kids[0].code, NOW));
    expect(err).toBeInstanceOf(ForbiddenError);
    expect((err as ForbiddenError).payload.code).toBe("chooseBranch");
    expect(await failure(scanIntoSession(fx.db, owner, seouf, sessionId, kids[0].code, NOW))).toBeInstanceOf(
      NotFoundError,
    );
    expect(await failure(scanIntoSession(fx.db, owner, miami, "nope", kids[0].code, NOW))).toBeInstanceOf(
      NotFoundError,
    );
    expect(await rowsOf(sessionId)).toHaveLength(0);
  });
});

describe("what a scanned student owes (spec 2026-12-14-payments-design §5.9)", () => {
  let cashier: Actor;
  beforeAll(async () => {
    cashier = await makeActor(fx, {
      role: "staff",
      center: "miami",
      username: "mcashier",
      permissions: ["attendance.view", "attendance.add", "payments.view"],
    });
  });

  /** December's fee of `studentId`'s enrolment, 60 pounds. */
  async function owe(studentId: string) {
    const [e] = await fx.db.select().from(enrollments).where(eq(enrollments.studentId, studentId));
    await fx.db.insert(charges).values({
      centerId: fx.miamiId,
      studentId,
      kind: "monthly",
      enrollmentId: e.id,
      period: "2026-12",
      amount: 6000,
      dueDate: "2026-12-01",
    });
  }

  it("marked and already carry it with payments.view; nothing owed is null", async () => {
    const { kids, sessionId } = await openWith(2);
    await owe(kids[0].id);
    expect(await scanIntoSession(fx.db, cashier, miami, sessionId, kids[0].code, NOW)).toMatchObject({
      kind: "marked",
      status: "present",
      owes: 6000,
    });
    expect(await scanIntoSession(fx.db, cashier, miami, sessionId, kids[0].code, LATER)).toMatchObject({
      kind: "already",
      owes: 6000,
    });
    expect(await scanIntoSession(fx.db, cashier, miami, sessionId, kids[1].code, NOW)).toMatchObject({
      kind: "marked",
      owes: null,
    });
  });

  it("without payments.view the scan works the same and says nothing about money", async () => {
    const { kids, sessionId } = await openWith(1);
    await owe(kids[0].id);
    for (const kind of ["marked", "already"]) {
      expect(await scanIntoSession(fx.db, adder, miami, sessionId, kids[0].code, NOW)).toMatchObject({ kind, owes: null });
    }
  });

  it("notInGroup and the guest added from it carry it too", async () => {
    const { kids } = await openWith(1);
    await owe(kids[0].id);
    const { sessionId } = await openWith(0);
    expect(await scanIntoSession(fx.db, cashier, miami, sessionId, kids[0].code, NOW)).toMatchObject({
      kind: "notInGroup",
      owes: 6000,
    });
    expect(await addGuest(fx.db, cashier, miami, sessionId, kids[0].id, NOW)).toMatchObject({
      kind: "marked",
      guest: true,
      owes: 6000,
    });
  });
});

describe("addGuest", () => {
  it("refuses a closed session, another branch's student, and a deleted or inactive student", async () => {
    const { sessionId } = await openWith(0);
    const seoufKid = await makeStudent(fx, "seouf");
    const gone = await makeStudent(fx, "miami", { name: "ضيف ممسوح" });
    const off = await makeStudent(fx, "miami", { name: "ضيف موقوف" });
    await fx.db.update(students).set({ deletedAt: new Date() }).where(eq(students.id, gone.id));
    await fx.db.update(students).set({ status: "inactive" }).where(eq(students.id, off.id));

    expect(await failure(addGuest(fx.db, adder, miami, sessionId, seoufKid.id, NOW))).toBeInstanceOf(NotFoundError);
    expect(await failure(addGuest(fx.db, adder, miami, sessionId, "nope", NOW))).toBeInstanceOf(NotFoundError);
    expect(await addGuest(fx.db, adder, miami, sessionId, gone.id, NOW)).toEqual({
      kind: "refused",
      reason: "deleted",
      studentName: "ضيف ممسوح",
      currentCode: null,
    });
    expect(await addGuest(fx.db, adder, miami, sessionId, off.id, NOW)).toEqual({
      kind: "refused",
      reason: "inactive",
      studentName: "ضيف موقوف",
      currentCode: null,
    });
    expect(await failure(addGuest(fx.db, viewer, miami, sessionId, off.id, NOW))).toBeInstanceOf(ForbiddenError);

    await closeSession(fx.db, adder, miami, sessionId, NOW);
    const late = await makeStudent(fx, "miami");
    expect(await addGuest(fx.db, adder, miami, sessionId, late.id, NOW)).toEqual({ kind: "closed" });
    expect(await rowsOf(sessionId)).toHaveLength(0);
  });
});

describe("setMark", () => {
  it("before close: overwrites a roster student's row by hand (method manual), not logged", async () => {
    const { kids, sessionId } = await openWith(2);
    await setMark(fx.db, adder, miami, sessionId, kids[0].id, "excused", NOW);
    expect(await rowOf(sessionId, kids[0].id)).toMatchObject({
      status: "excused",
      method: "manual",
      guest: false,
      markedBy: adder.userId,
    });
    await scanIntoSession(fx.db, adder, miami, sessionId, kids[1].code, NOW);
    await setMark(fx.db, adder, miami, sessionId, kids[1].id, "late", LATER);
    expect(await rowOf(sessionId, kids[1].id)).toMatchObject({ status: "late", method: "manual" });
    expect(await logs(sessionId, "attendance.change")).toHaveLength(0);
  });

  it("before close: a guest row can be set by hand and stays a guest", async () => {
    const { sessionId } = await openWith(0);
    const visitor = await makeStudent(fx, "miami");
    await addGuest(fx.db, adder, miami, sessionId, visitor.id, NOW);
    await setMark(fx.db, adder, miami, sessionId, visitor.id, "excused", NOW);
    expect(await rowOf(sessionId, visitor.id)).toMatchObject({ status: "excused", method: "manual", guest: true });
  });

  it("a student not on the roster and without a row is not found", async () => {
    const { sessionId } = await openWith(1);
    const outsider = await makeStudent(fx, "miami");
    expect(await failure(setMark(fx.db, adder, miami, sessionId, outsider.id, "present", NOW))).toBeInstanceOf(
      NotFoundError,
    );
    expect(await rowOf(sessionId, outsider.id)).toBeUndefined();
  });

  it("an unknown status is invalid; an open session from an earlier day is sessionClosed", async () => {
    const { kids, sessionId } = await openWith(1);
    const err = await failure(setMark(fx.db, adder, miami, sessionId, kids[0].id, "gone" as AttendanceStatus, NOW));
    expect(err).toBeInstanceOf(ValidationError);
    expect((err as ValidationError).payload.code).toBe("invalid");
    const stale = await failure(setMark(fx.db, adder, miami, sessionId, kids[0].id, "present", JUST_AFTER_MIDNIGHT));
    expect(stale).toBeInstanceOf(ValidationError);
    expect((stale as ValidationError).payload.code).toBe("sessionClosed");
    expect(await rowsOf(sessionId)).toHaveLength(0);
  });

  it("after close: needs attendance.edit, changes an existing row and logs from/to", async () => {
    const { kids, sessionId } = await openWith(1);
    const [kid] = kids;
    await closeSession(fx.db, adder, miami, sessionId, NOW);

    expect(await failure(setMark(fx.db, adder, miami, sessionId, kid.id, "excused", LATER))).toBeInstanceOf(
      ForbiddenError,
    );
    expect(await rowOf(sessionId, kid.id)).toMatchObject({ status: "absent", method: "close" });

    // Any later day, too.
    await setMark(fx.db, editor, miami, sessionId, kid.id, "excused", JUST_AFTER_MIDNIGHT);
    expect(await rowOf(sessionId, kid.id)).toMatchObject({ status: "excused", method: "manual", markedBy: editor.userId });
    const changes = await logs(sessionId, "attendance.change");
    expect(changes).toHaveLength(1);
    expect(changes[0]).toMatchObject({ entity: "class_session", userId: editor.userId, centerId: fx.miamiId });
    expect(changes[0].details).toMatchObject({ studentId: kid.id, from: "absent", to: "excused" });

    // The same status again changes nothing and logs nothing.
    await setMark(fx.db, editor, miami, sessionId, kid.id, "excused", LATER);
    expect(await logs(sessionId, "attendance.change")).toHaveLength(1);
  });

  it("after close: a student with no row is not found (adding needs a reopen)", async () => {
    const { sessionId } = await openWith(0);
    await closeSession(fx.db, adder, miami, sessionId, NOW);
    const outsider = await makeStudent(fx, "miami");
    expect(await failure(setMark(fx.db, editor, miami, sessionId, outsider.id, "present", LATER))).toBeInstanceOf(
      NotFoundError,
    );
    expect(await rowsOf(sessionId)).toHaveLength(0);
  });

  it("needs one branch and the branch's session; a viewer is forbidden", async () => {
    const { kids, sessionId } = await openWith(1);
    expect(await failure(setMark(fx.db, viewer, miami, sessionId, kids[0].id, "present", NOW))).toBeInstanceOf(
      ForbiddenError,
    );
    const err = await failure(setMark(fx.db, owner, all, sessionId, kids[0].id, "present", NOW));
    expect((err as ForbiddenError).payload.code).toBe("chooseBranch");
    expect(await failure(setMark(fx.db, owner, seouf, sessionId, kids[0].id, "present", NOW))).toBeInstanceOf(
      NotFoundError,
    );
    expect(await rowsOf(sessionId)).toHaveLength(0);
  });
});
