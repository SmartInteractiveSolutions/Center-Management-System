import { eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { attendance, classSessions, students, termCleanups } from "@/db/schema";
import type { AttendanceStatus } from "@/db/schema";
import { ForbiddenError, NotFoundError } from "@/lib/errors";
import type { Actor } from "@/server/actor";
import type { CenterScope } from "@/server/scope";
import { groupSessions, studentAttendance } from "@/server/attendance/history";
import { createFixture, makeActor, makeGroup, makeStudent, type Fixture } from "../../helpers/fixtures";
import { testScope } from "../../helpers/scope";

// History on the student profile and the group page (spec 2026-12-14-attendance-design §5.3).

let fx: Fixture;
let owner: Actor;
let viewer: Actor;
let adderOnly: Actor;
let seoufViewer: Actor;
let miami: CenterScope;
let seouf: CenterScope;
let all: CenterScope;

beforeAll(async () => {
  fx = await createFixture();
  owner = await makeActor(fx, { role: "owner", username: "owner1" });
  viewer = await makeActor(fx, { role: "staff", center: "miami", username: "mviewer", permissions: ["attendance.view"] });
  adderOnly = await makeActor(fx, { role: "staff", center: "miami", username: "madder", permissions: ["attendance.add"] });
  seoufViewer = await makeActor(fx, { role: "staff", center: "seouf", username: "sviewer", permissions: ["attendance.view"] });
  miami = await testScope(fx, fx.miamiId);
  seouf = await testScope(fx, fx.seoufId);
  all = await testScope(fx, "all");
});

async function failure(p: Promise<unknown>) {
  const err = await p.then(() => null, (e: unknown) => e);
  expect(err).not.toBeNull();
  return err;
}

const centerOf = (c: "miami" | "seouf") => (c === "miami" ? fx.miamiId : fx.seoufId);

async function session(groupId: string, date: string, opts: { closed?: boolean; center?: "miami" | "seouf" } = {}) {
  const [row] = await fx.db
    .insert(classSessions)
    .values({
      centerId: centerOf(opts.center ?? "miami"),
      groupId,
      date,
      closedAt: opts.closed ? new Date(`${date}T18:00:00Z`) : null,
    })
    .returning({ id: classSessions.id });
  return row.id;
}

async function mark(
  sessionId: string,
  studentId: string,
  status: AttendanceStatus,
  opts: { guest?: boolean; center?: "miami" | "seouf" } = {},
) {
  await fx.db.insert(attendance).values({
    centerId: centerOf(opts.center ?? "miami"),
    sessionId,
    studentId,
    status,
    method: "manual",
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

describe("studentAttendance", () => {
  it("lists the student's rows newest first, with the group, the guest flag and the counts", async () => {
    const own = await makeGroup(fx, "miami");
    const other = await makeGroup(fx, "miami");
    const kid = await makeStudent(fx, "miami");
    const someoneElse = await makeStudent(fx, "miami");

    const d1 = await session(own.id, "2026-12-01", { closed: true });
    const d2 = await session(own.id, "2026-12-05", { closed: true });
    const d3 = await session(other.id, "2026-12-07", { closed: true });
    const d4 = await session(own.id, "2026-12-09", { closed: true });
    const d5 = await session(own.id, "2026-12-12");
    await mark(d1, kid.id, "present");
    await mark(d2, kid.id, "absent");
    await mark(d3, kid.id, "late", { guest: true });
    await mark(d4, kid.id, "excused");
    await mark(d5, kid.id, "late");
    await mark(d5, someoneElse.id, "present");

    const { rows, counts } = await studentAttendance(fx.db, viewer, miami, kid.id);
    expect(rows.map((r) => [r.sessionId, r.date, r.status, r.guest])).toEqual([
      [d5, "2026-12-12", "late", false],
      [d4, "2026-12-09", "excused", false],
      [d3, "2026-12-07", "late", true],
      [d2, "2026-12-05", "absent", false],
      [d1, "2026-12-01", "present", false],
    ]);
    expect(rows[0].groupId).toBe(own.id);
    expect(rows[2].groupId).toBe(other.id);
    expect(rows[0].group.subject.name).toBeTruthy();
    expect(rows[0].group.teacher.name).toBeTruthy();
    expect(counts).toEqual({ present: 1, late: 2, absent: 1, excused: 1 });

    // "All branches" reads it too; the owner as well.
    expect((await studentAttendance(fx.db, owner, all, kid.id)).rows).toHaveLength(5);
  });

  it("a student with no rows has an empty list and zero counts", async () => {
    const kid = await makeStudent(fx, "miami");
    expect(await studentAttendance(fx.db, viewer, miami, kid.id)).toEqual({
      rows: [],
      counts: { present: 0, late: 0, absent: 0, excused: 0 },
    });
  });

  it("another branch's student, a hidden student or a bad id is not found", async () => {
    const seoufKid = await makeStudent(fx, "seouf");
    expect(await failure(studentAttendance(fx.db, viewer, miami, seoufKid.id))).toBeInstanceOf(NotFoundError);
    expect(await failure(studentAttendance(fx.db, owner, miami, seoufKid.id))).toBeInstanceOf(NotFoundError);
    expect((await studentAttendance(fx.db, seoufViewer, seouf, seoufKid.id)).rows).toEqual([]);

    const hidden = await makeStudent(fx, "miami");
    await hide(hidden.id);
    expect(await failure(studentAttendance(fx.db, viewer, miami, hidden.id))).toBeInstanceOf(NotFoundError);
    expect(await failure(studentAttendance(fx.db, viewer, miami, "nope"))).toBeInstanceOf(NotFoundError);
  });

  it("needs attendance.view", async () => {
    const kid = await makeStudent(fx, "miami");
    expect(await failure(studentAttendance(fx.db, adderOnly, miami, kid.id))).toBeInstanceOf(ForbiddenError);
  });
});

describe("groupSessions", () => {
  it("lists the group's sessions newest first with counts that match the rows; guests apart", async () => {
    const group = await makeGroup(fx, "miami");
    const kids = [];
    for (let i = 0; i < 5; i++) kids.push(await makeStudent(fx, "miami"));
    const guest = await makeStudent(fx, "miami");

    const first = await session(group.id, "2026-12-02", { closed: true });
    const second = await session(group.id, "2026-12-06", { closed: true });
    const today = await session(group.id, "2026-12-13");
    // Another group's session never shows.
    const elsewhere = await session((await makeGroup(fx, "miami")).id, "2026-12-06", { closed: true });
    await mark(elsewhere, kids[0].id, "present");

    const firstMarks: AttendanceStatus[] = ["present", "present", "late", "absent", "excused"];
    for (let i = 0; i < 5; i++) await mark(first, kids[i].id, firstMarks[i]);
    await mark(first, guest.id, "present", { guest: true });
    const secondMarks: AttendanceStatus[] = ["absent", "absent", "present", "late", "late"];
    for (let i = 0; i < 5; i++) await mark(second, kids[i].id, secondMarks[i]);
    await mark(today, kids[0].id, "present");

    const list = await groupSessions(fx.db, viewer, miami, group.id);
    expect(list).toEqual([
      { sessionId: today, date: "2026-12-13", closed: false, present: 1, late: 0, absent: 0, excused: 0, guests: 0 },
      { sessionId: second, date: "2026-12-06", closed: true, present: 1, late: 2, absent: 2, excused: 0, guests: 0 },
      { sessionId: first, date: "2026-12-02", closed: true, present: 2, late: 1, absent: 1, excused: 1, guests: 1 },
    ]);
    expect(await groupSessions(fx.db, owner, all, group.id)).toEqual(list);
  });

  it("leaves a hidden student's rows out of the counts", async () => {
    const group = await makeGroup(fx, "miami");
    const shown = await makeStudent(fx, "miami");
    const hidden = await makeStudent(fx, "miami");
    const s = await session(group.id, "2026-12-03", { closed: true });
    await mark(s, shown.id, "present");
    await mark(s, hidden.id, "present");
    await hide(hidden.id);
    const [row] = await groupSessions(fx.db, viewer, miami, group.id);
    expect(row.present).toBe(1);
  });

  it("a group with no sessions has none; another branch's group or a bad id is not found; needs attendance.view", async () => {
    const empty = await makeGroup(fx, "miami");
    expect(await groupSessions(fx.db, viewer, miami, empty.id)).toEqual([]);
    const seoufGroup = await makeGroup(fx, "seouf");
    expect(await failure(groupSessions(fx.db, viewer, miami, seoufGroup.id))).toBeInstanceOf(NotFoundError);
    expect(await failure(groupSessions(fx.db, viewer, miami, "nope"))).toBeInstanceOf(NotFoundError);
    expect(await failure(groupSessions(fx.db, adderOnly, miami, empty.id))).toBeInstanceOf(ForbiddenError);
  });
});
