import { and, eq, isNull, lt } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { activityLog, attendance, classSessions, enrollments, students, termCleanups } from "@/db/schema";
import type { AttendanceMethod, AttendanceStatus } from "@/db/schema";
import { ForbiddenError, NotFoundError, ValidationError } from "@/lib/errors";
import type { Actor } from "@/server/actor";
import type { CenterScope } from "@/server/scope";
import { getRegister } from "@/server/attendance/board";
import {
  closeSession,
  closeStaleSessions,
  openSession,
  reopenSession,
  sessionRoster,
} from "@/server/attendance/sessions";
import { createFixture, makeActor, makeGroup, makeStudent, type Fixture } from "../../helpers/fixtures";
import { testScope } from "../../helpers/scope";

// Saturday 19 December 2026, 15:10 in Cairo (UTC+2 in winter).
const NOW = new Date("2026-12-19T13:10:00Z");
const TODAY = "2026-12-19";
const YESTERDAY = "2026-12-18";
const TOMORROW = "2026-12-20";
const NEXT_DAY = new Date("2026-12-20T09:00:00Z");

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

async function enrol(
  groupId: string,
  studentId: string,
  startDate: string,
  endDate: string | null = null,
  center: "miami" | "seouf" = "miami",
) {
  await fx.db.insert(enrollments).values({
    centerId: center === "miami" ? fx.miamiId : fx.seoufId,
    groupId,
    studentId,
    startDate,
    endDate,
  });
}

/** Name prefixes that sort in this order. */
const LETTERS = ["ا", "ب", "ت", "ث", "ج"];

/** A group with `n` students enrolled since the start of the month, by name order. */
async function groupWith(n: number, center: "miami" | "seouf" = "miami") {
  const group = await makeGroup(fx, center);
  const ids: string[] = [];
  for (let i = 0; i < n; i++) {
    const s = await makeStudent(fx, center, { name: `طالب ${LETTERS[i]} ${group.id.slice(0, 4)}` });
    await enrol(group.id, s.id, "2026-12-01", null, center);
    ids.push(s.id);
  }
  return { group, ids };
}

async function mark(
  sessionId: string,
  studentId: string,
  status: AttendanceStatus,
  opts: { method?: AttendanceMethod; guest?: boolean; center?: "miami" | "seouf" } = {},
) {
  await fx.db.insert(attendance).values({
    centerId: (opts.center ?? "miami") === "miami" ? fx.miamiId : fx.seoufId,
    sessionId,
    studentId,
    status,
    method: opts.method ?? "scan",
    guest: opts.guest ?? false,
  });
}

async function hide(studentId: string) {
  const [cleanup] = await fx.db
    .insert(termCleanups)
    .values({ centerId: fx.miamiId, purgeAfter: new Date(Date.now() + 7 * 864e5) })
    .returning();
  await fx.db.update(students).set({ cleanupId: cleanup.id }).where(eq(students.id, studentId));
}

async function sessionRow(id: string) {
  const [row] = await fx.db.select().from(classSessions).where(eq(classSessions.id, id));
  return row;
}

async function rowsOf(sessionId: string) {
  return fx.db.select().from(attendance).where(eq(attendance.sessionId, sessionId));
}

async function logs(entityId: string, action: string) {
  return fx.db
    .select()
    .from(activityLog)
    .where(and(eq(activityLog.entityId, entityId), eq(activityLog.action, action)));
}

/** An open session inserted directly (any date), for the cron and register tests. */
async function rawSession(groupId: string, date: string, center: "miami" | "seouf" = "miami") {
  const [row] = await fx.db
    .insert(classSessions)
    .values({ centerId: center === "miami" ? fx.miamiId : fx.seoufId, groupId, date })
    .returning({ id: classSessions.id });
  return row.id;
}

describe("sessionRoster", () => {
  it("lists students whose enrolment is open on the date (end date exclusive), active, not deleted, not hidden; once each, by name", async () => {
    const group = await makeGroup(fx, "miami");
    const make = (name: string) => makeStudent(fx, "miami", { name });
    const endedYesterday = await make("ر انتهى امبارح");
    const startsTomorrow = await make("ر يبدأ بكرة");
    const reopened = await make("ب اتقفل واتفتح");
    const plain = await make("أ عادي");
    const inactive = await make("ر موقوف");
    const deleted = await make("ر ممسوح");
    const hidden = await make("ر متخبي");
    const endsToday = await make("ت ينتهي النهارده");

    await enrol(group.id, endedYesterday.id, "2026-12-01", YESTERDAY);
    await enrol(group.id, startsTomorrow.id, TOMORROW);
    await enrol(group.id, reopened.id, "2026-12-01", TODAY);
    await enrol(group.id, reopened.id, TODAY);
    await enrol(group.id, plain.id, "2026-12-01");
    await enrol(group.id, endsToday.id, "2026-12-01", TODAY);
    for (const s of [inactive, deleted, hidden]) await enrol(group.id, s.id, "2026-12-01");
    await fx.db.update(students).set({ status: "inactive" }).where(eq(students.id, inactive.id));
    await fx.db.update(students).set({ deletedAt: new Date() }).where(eq(students.id, deleted.id));
    await hide(hidden.id);

    const roster = await sessionRoster(fx.db, fx.miamiId, group.id, TODAY);
    expect(roster).toEqual([
      { studentId: plain.id, name: "أ عادي", code: plain.code },
      { studentId: reopened.id, name: "ب اتقفل واتفتح", code: reopened.code },
    ]);
    // An enrolment ended today (§5.7) is off today's roster but on yesterday's; one ended yesterday is off both.
    expect((await sessionRoster(fx.db, fx.miamiId, group.id, YESTERDAY)).map((r) => r.studentId)).toEqual([
      plain.id,
      reopened.id,
      endsToday.id,
    ]);
    // Another branch id finds nothing.
    expect(await sessionRoster(fx.db, fx.seoufId, group.id, TODAY)).toEqual([]);
  });
});

describe("openSession", () => {
  it("creates today's session once; a second open returns the same id and logs nothing", async () => {
    const group = await makeGroup(fx, "miami");
    const first = await openSession(fx.db, adder, miami, group.id, NOW);
    const second = await openSession(fx.db, adder, miami, group.id, NOW);
    expect(second.sessionId).toBe(first.sessionId);

    const row = await sessionRow(first.sessionId);
    expect(row).toMatchObject({ centerId: fx.miamiId, groupId: group.id, date: TODAY, openedBy: adder.userId, closedAt: null });
    const opened = await logs(first.sessionId, "attendance.open");
    expect(opened).toHaveLength(1);
    expect(opened[0]).toMatchObject({ entity: "class_session", userId: adder.userId, centerId: fx.miamiId });
  });

  it("refuses an inactive group with ValidationError groupInactive", async () => {
    const group = await makeGroup(fx, "miami", { active: false });
    const err = await failure(openSession(fx.db, adder, miami, group.id, NOW));
    expect(err).toBeInstanceOf(ValidationError);
    expect((err as ValidationError).payload.code).toBe("groupInactive");
  });

  it("does not find another branch's group or a malformed id", async () => {
    const group = await makeGroup(fx, "seouf");
    expect(await failure(openSession(fx.db, owner, miami, group.id, NOW))).toBeInstanceOf(NotFoundError);
    expect(await failure(openSession(fx.db, owner, miami, "nope", NOW))).toBeInstanceOf(NotFoundError);
    const sessions = await fx.db.select().from(classSessions).where(eq(classSessions.groupId, group.id));
    expect(sessions).toHaveLength(0);
  });

  it("is refused in the All branches scope and without attendance.add", async () => {
    const group = await makeGroup(fx, "miami");
    const err = await failure(openSession(fx.db, owner, all, group.id, NOW));
    expect(err).toBeInstanceOf(ForbiddenError);
    expect((err as ForbiddenError).payload.code).toBe("chooseBranch");
    expect(await failure(openSession(fx.db, viewer, miami, group.id, NOW))).toBeInstanceOf(ForbiddenError);
  });
});

describe("getRegister", () => {
  it("does not find another branch's session; refuses an actor without attendance rights", async () => {
    const { group } = await groupWith(1, "seouf");
    const { sessionId } = await openSession(fx.db, owner, seouf, group.id, NOW);
    expect(await failure(getRegister(fx.db, owner, miami, sessionId))).toBeInstanceOf(NotFoundError);
    expect(await failure(getRegister(fx.db, viewer, miami, sessionId))).toBeInstanceOf(NotFoundError);
    expect(await failure(getRegister(fx.db, owner, miami, "nope"))).toBeInstanceOf(NotFoundError);
    const nobody = await makeActor(fx, { role: "staff", center: "miami", username: "nobody1", permissions: ["students.view"] });
    expect(await failure(getRegister(fx.db, nobody, miami, sessionId))).toBeInstanceOf(ForbiddenError);
  });

  it("shows the open roster with rows and guests; omits a hidden student's row", async () => {
    const { group, ids } = await groupWith(4);
    const [a, b, c, d] = ids;
    const guest = await makeStudent(fx, "miami", { name: "ي ضيف" });
    const { sessionId } = await openSession(fx.db, adder, miami, group.id, NOW);
    await mark(sessionId, a, "present");
    await mark(sessionId, b, "late");
    await mark(sessionId, d, "present");
    await mark(sessionId, guest.id, "present", { guest: true });
    await hide(d);

    const reg = await getRegister(fx.db, viewer, miami, sessionId);
    expect(reg.session).toEqual({ id: sessionId, groupId: group.id, date: TODAY, closed: false, closedAutomatically: false });
    expect(reg.group).toMatchObject({ startTime: "15:00", endTime: "16:00", weekdays: [6] });
    expect(reg.group.roomName).toBeTruthy();
    expect(reg.rows.map((r) => [r.studentId, r.status, r.guest])).toEqual([
      [a, "present", false],
      [b, "late", false],
      [c, null, false],
      [guest.id, "present", true],
    ]);
    expect(reg.rows.find((r) => r.studentId === a)).toMatchObject({ method: "scan" });
    expect(typeof reg.rows.find((r) => r.studentId === a)!.markedAt).toBe("string");
    expect(reg.rows.find((r) => r.studentId === c)).toMatchObject({ method: null, markedAt: null });
    expect(reg.counts).toEqual({ present: 1, late: 1, absent: 0, excused: 0, notYet: 1, roster: 3, guests: 1 });
  });
});

describe("closeSession", () => {
  it("marks absent exactly the unmarked roster, not guests or marked rows; a second close is a no-op", async () => {
    const { group, ids } = await groupWith(4);
    const [scanned, excused, missing1, missing2] = ids;
    const guest = await makeStudent(fx, "miami");
    const { sessionId } = await openSession(fx.db, adder, miami, group.id, NOW);
    await mark(sessionId, scanned, "present");
    await mark(sessionId, excused, "excused", { method: "manual" });
    await mark(sessionId, guest.id, "present", { guest: true });

    expect(await closeSession(fx.db, adder, miami, sessionId, NOW)).toEqual({ markedAbsent: 2 });
    const rows = await rowsOf(sessionId);
    const byStudent = new Map(rows.map((r) => [r.studentId, r]));
    expect(rows).toHaveLength(5);
    for (const id of [missing1, missing2]) {
      expect(byStudent.get(id)).toMatchObject({ status: "absent", method: "close", guest: false, markedBy: adder.userId });
    }
    expect(byStudent.get(scanned)).toMatchObject({ status: "present", method: "scan" });
    expect(byStudent.get(excused)).toMatchObject({ status: "excused", method: "manual" });
    expect(byStudent.get(guest.id)).toMatchObject({ status: "present", guest: true });
    expect(await sessionRow(sessionId)).toMatchObject({ closedBy: adder.userId });
    expect((await sessionRow(sessionId)).closedAt).not.toBeNull();

    expect(await closeSession(fx.db, adder, miami, sessionId, NOW)).toEqual({ markedAbsent: 0 });
    expect(await rowsOf(sessionId)).toHaveLength(5);
    const closed = await logs(sessionId, "attendance.close");
    expect(closed).toHaveLength(1);
    expect(closed[0]).toMatchObject({ entity: "class_session", userId: adder.userId });

    const reg = await getRegister(fx.db, adder, miami, sessionId);
    expect(reg.session).toMatchObject({ closed: true, closedAutomatically: false });
    expect(reg.counts).toEqual({ present: 1, late: 0, absent: 2, excused: 1, notYet: 0, roster: 4, guests: 1 });
  });

  it("refuses the All branches scope without reading, and another branch's session is not found", async () => {
    const { group } = await groupWith(1);
    const { sessionId } = await openSession(fx.db, adder, miami, group.id, NOW);
    const err = await failure(closeSession(fx.db, owner, all, sessionId, NOW));
    expect(err).toBeInstanceOf(ForbiddenError);
    expect((err as ForbiddenError).payload.code).toBe("chooseBranch");
    expect(await failure(closeSession(fx.db, owner, seouf, sessionId, NOW))).toBeInstanceOf(NotFoundError);
    expect(await failure(closeSession(fx.db, viewer, miami, sessionId, NOW))).toBeInstanceOf(ForbiddenError);
    expect((await sessionRow(sessionId)).closedAt).toBeNull();
    expect(await rowsOf(sessionId)).toHaveLength(0);
  });
});

describe("reopenSession", () => {
  it("reopens the same Cairo day; the next day is reopenPastDay; needs attendance.edit", async () => {
    const { group } = await groupWith(2);
    const { sessionId } = await openSession(fx.db, adder, miami, group.id, NOW);
    await closeSession(fx.db, adder, miami, sessionId, NOW);

    expect(await failure(reopenSession(fx.db, adder, miami, sessionId, NOW))).toBeInstanceOf(ForbiddenError);

    const err = await failure(reopenSession(fx.db, editor, miami, sessionId, NEXT_DAY));
    expect(err).toBeInstanceOf(ValidationError);
    expect((err as ValidationError).payload.code).toBe("reopenPastDay");
    expect((await sessionRow(sessionId)).closedAt).not.toBeNull();

    await reopenSession(fx.db, editor, miami, sessionId, NOW);
    expect(await sessionRow(sessionId)).toMatchObject({ closedAt: null, closedBy: null });
    // The absent rows written by closing stay; the register is the roster again.
    expect(await rowsOf(sessionId)).toHaveLength(2);
    const reopened = await logs(sessionId, "attendance.reopen");
    expect(reopened).toHaveLength(1);
    expect(reopened[0]).toMatchObject({ entity: "class_session", userId: editor.userId });

    expect(await failure(reopenSession(fx.db, editor, all, sessionId, NOW))).toBeInstanceOf(ForbiddenError);
    expect(await failure(reopenSession(fx.db, editor, seouf, sessionId, NOW))).toBeInstanceOf(NotFoundError);
  });
});

describe("closeStaleSessions", () => {
  it("closes earlier days' open sessions in every branch, absent rows with no marker, and leaves today's open", async () => {
    const m = await groupWith(2);
    const s = await groupWith(1, "seouf");
    const staleMiami = await rawSession(m.group.id, YESTERDAY);
    await mark(staleMiami, m.ids[0], "present");
    const staleSeouf = await rawSession(s.group.id, YESTERDAY, "seouf");
    const today = await rawSession(m.group.id, TODAY);

    const openBefore = await fx.db
      .select({ id: classSessions.id })
      .from(classSessions)
      .where(and(isNull(classSessions.closedAt), lt(classSessions.date, TODAY)));
    expect(openBefore.length).toBeGreaterThanOrEqual(2);

    expect(await closeStaleSessions(fx.db, NOW)).toEqual({ closed: openBefore.length });

    for (const id of [staleMiami, staleSeouf]) {
      const row = await sessionRow(id);
      expect(row.closedAt).not.toBeNull();
      expect(row.closedBy).toBeNull();
      const auto = await logs(id, "attendance.autoClose");
      expect(auto).toHaveLength(1);
      expect(auto[0]).toMatchObject({ entity: "class_session", userId: null });
    }
    const absent = (await rowsOf(staleMiami)).find((r) => r.studentId === m.ids[1]);
    expect(absent).toMatchObject({ status: "absent", method: "close", markedBy: null });
    expect(await rowsOf(staleMiami)).toHaveLength(2);
    expect(await rowsOf(staleSeouf)).toHaveLength(1);
    expect((await sessionRow(today)).closedAt).toBeNull();

    const reg = await getRegister(fx.db, owner, miami, staleMiami);
    expect(reg.session).toMatchObject({ closed: true, closedAutomatically: true });
    expect(reg.rows.map((r) => r.status)).toEqual(["present", "absent"]);

    expect(await closeStaleSessions(fx.db, NOW)).toEqual({ closed: 0 });
  });
});
