import { eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { activityLog, enrollments, parents, session, studentCards, students, termCleanups, user } from "@/db/schema";
import { cairoDate } from "@/lib/cairo-today";
import { ForbiddenError, NotFoundError, ValidationError } from "@/lib/errors";
import type { Actor } from "@/server/actor";
import type { CenterScope } from "@/server/scope";
import {
  deleteStudent,
  getStudent,
  listStudents,
  restoreStudent,
  setStudentActive,
  updateStudent,
} from "@/server/students/students";
import {
  createFixture,
  makeActor,
  makeBatch,
  makeGroup,
  makeLogin,
  makeParent,
  makeStudent,
  type Fixture,
} from "../../helpers/fixtures";
import { testScope } from "../../helpers/scope";

let fx: Fixture;
let owner: Actor;
let viewer: Actor;
let editor: Actor;
let miami: CenterScope;
let seouf: CenterScope;
let all: CenterScope;

beforeAll(async () => {
  fx = await createFixture();
  owner = await makeActor(fx, { role: "owner", username: "owner1" });
  viewer = await makeActor(fx, { role: "staff", center: "miami", username: "mviewer", permissions: ["students.view"] });
  editor = await makeActor(fx, {
    role: "staff",
    center: "miami",
    username: "meditor",
    permissions: ["students.view", "students.edit"],
  });
  miami = await testScope(fx, fx.miamiId);
  seouf = await testScope(fx, fx.seoufId);
  all = await testScope(fx, "all");
});

async function failure(p: Promise<unknown>) {
  const err = await p.then(() => null, (e: unknown) => e);
  expect(err).not.toBeNull();
  return err;
}

async function enrol(studentId: string, groupId: string, startDate = "2026-01-01") {
  const [row] = await fx.db
    .insert(enrollments)
    .values({ centerId: fx.miamiId, studentId, groupId, startDate })
    .returning();
  return row;
}

async function userRow(id: string) {
  const [row] = await fx.db.select().from(user).where(eq(user.id, id));
  return row;
}

const ids = (rows: { id: string }[]) => rows.map((r) => r.id);

describe("listStudents", () => {
  it("listStudents q finds by name, by 'm000123', by 'ة-000123', by an old (lost) card's code, by parent phone", async () => {
    // Own fixture so M-000123 is free and the result set is small.
    const fx = await createFixture();
    const owner = await makeActor(fx, { role: "owner", username: "owner1" });
    const miami = await testScope(fx, fx.miamiId);
    const parent = await makeParent(fx, "miami", { name: "أحمد", phone: "01011112222" });
    const target = await makeStudent(fx, "miami", { name: "أسماء فاطمة", code: "M-000123", parentId: parent.id });
    const other = await makeStudent(fx, "miami", { name: "كريم" });

    // A lost card: the student's old card is retired, a new one is active; the ID stays M-000123.
    const spare = (await makeBatch(fx, "miami", 1)).codes[0];
    await fx.db
      .update(studentCards)
      .set({ status: "retired", retiredReason: "lost", retiredAt: new Date() })
      .where(eq(studentCards.id, target.cardId));
    await fx.db
      .update(studentCards)
      .set({ status: "active", studentId: target.id, assignedAt: new Date() })
      .where(eq(studentCards.code, spare));

    const find = async (q: string) => ids((await listStudents(fx.db, owner, miami, { q })).rows);
    // Names: the hamza and taa marbuta fold both ways.
    expect(await find("اسماء")).toEqual([target.id]);
    expect(await find("أسماء")).toEqual([target.id]);
    expect(await find("فاطمه")).toEqual([target.id]);
    expect(await find("كريم")).toEqual([other.id]);
    // IDs, in any accepted form.
    expect(await find("m000123")).toEqual([target.id]);
    expect(await find("ة-000123")).toEqual([target.id]);
    expect(await find(" M-000123 ")).toEqual([target.id]);
    // The new card's code, and the old one's (which is also the ID).
    expect(await find(spare.toLowerCase())).toEqual([target.id]);
    // Parent phone, typed any way.
    expect(await find("+20 10 1111 2222")).toEqual([target.id]);
    expect(await find("٠١٠١١١١٢٢٢٢")).toEqual([target.id]);
    expect(await find("1111222")).toEqual([target.id]);
    // A LIKE wildcard is literal.
    expect(await find("%")).toEqual([]);

    const [row] = (await listStudents(fx.db, owner, miami, { q: "M-000123" })).rows;
    expect(row).toMatchObject({
      id: target.id,
      code: "M-000123",
      fullName: "أسماء فاطمة",
      status: "active",
      deleted: false,
      parentPhone: "01011112222",
      groups: [],
    });
    expect(row.levelName).toBeTruthy();
    expect(row.centerName).toBeTruthy();
  });

  it("hidden students never appear; deleted only under status 'deleted'", async () => {
    const level = (await makeStudent(fx, "miami")).levelId;
    const active = await makeStudent(fx, "miami", { levelId: level });
    const inactive = await makeStudent(fx, "miami", { levelId: level });
    const deleted = await makeStudent(fx, "miami", { levelId: level });
    const hidden = await makeStudent(fx, "miami", { levelId: level });
    const hiddenDeleted = await makeStudent(fx, "miami", { levelId: level });
    await fx.db.update(students).set({ status: "inactive" }).where(eq(students.id, inactive.id));
    await fx.db.update(students).set({ deletedAt: new Date() }).where(eq(students.id, deleted.id));
    const [cleanup] = await fx.db
      .insert(termCleanups)
      .values({ centerId: fx.miamiId, purgeAfter: new Date(Date.now() + 7 * 864e5) })
      .returning();
    await fx.db.update(students).set({ cleanupId: cleanup.id }).where(eq(students.id, hidden.id));
    await fx.db
      .update(students)
      .set({ cleanupId: cleanup.id, deletedAt: new Date() })
      .where(eq(students.id, hiddenDeleted.id));

    const list = async (status?: "active" | "inactive" | "deleted") =>
      ids((await listStudents(fx.db, viewer, miami, { levelId: level, status })).rows).sort();
    const without = (xs: string[]) => xs.filter((x) => ![hidden.id, hiddenDeleted.id].includes(x));
    const everyone = await list();
    expect(everyone).toContain(active.id);
    expect(everyone).toContain(inactive.id);
    expect(everyone).not.toContain(deleted.id);
    expect(without(everyone)).toEqual(everyone);
    expect(await list("active")).not.toContain(inactive.id);
    expect(await list("active")).toContain(active.id);
    expect(await list("inactive")).toEqual([inactive.id]);
    expect(await list("deleted")).toEqual([deleted.id]);
    // Not by code either.
    expect((await listStudents(fx.db, viewer, miami, { q: hidden.code })).rows).toEqual([]);
    expect((await listStudents(fx.db, viewer, miami, { q: hidden.code, status: "deleted" })).rows).toEqual([]);
    expect((await listStudents(fx.db, viewer, miami, { q: deleted.code, status: "deleted" })).rows[0].deleted).toBe(true);
  });

  it("filters by group (open enrolments), shows group names, stays in scope and needs students.view", async () => {
    const g = await makeGroup(fx, "miami");
    const inGroup = await makeStudent(fx, "miami");
    const ended = await makeStudent(fx, "miami");
    await enrol(inGroup.id, g.id);
    const e = await enrol(ended.id, g.id);
    await fx.db.update(enrollments).set({ endDate: "2026-02-01" }).where(eq(enrollments.id, e.id));
    const rows = (await listStudents(fx.db, viewer, miami, { groupId: g.id })).rows;
    expect(ids(rows)).toEqual([inGroup.id]);
    expect(rows[0].groups).toHaveLength(1);
    expect(rows[0].groups[0].startTime).toBe("15:00");

    const seoufStudent = await makeStudent(fx, "seouf");
    expect(ids((await listStudents(fx.db, owner, miami, { q: seoufStudent.code })).rows)).toEqual([]);
    expect(ids((await listStudents(fx.db, owner, all, { q: seoufStudent.code })).rows)).toEqual([seoufStudent.id]);
    expect(ids((await listStudents(fx.db, owner, seouf, { q: seoufStudent.code })).rows)).toEqual([seoufStudent.id]);
    const plain = await makeActor(fx, { role: "staff", center: "miami", username: "mplain", permissions: ["rooms.view"] });
    expect(await failure(listStudents(fx.db, plain, miami, {}))).toBeInstanceOf(ForbiddenError);
  });

  it("listStudents shows at most 200 and says when more matched: 200 is the whole list, 201 is truncated", async () => {
    const first = await makeStudent(fx, "miami", { name: "زحمة 000" });
    const [{ levelId, parentId }] = await fx.db
      .select({ levelId: students.levelId, parentId: students.parentId })
      .from(students)
      .where(eq(students.id, first.id));
    const more = (from: number, to: number) =>
      fx.db.insert(students).values(
        Array.from({ length: to - from }, (_, i) => ({
          centerId: fx.miamiId,
          code: `M-${900000 + from + i}`,
          fullName: `زحمة ${String(from + i).padStart(3, "0")}`,
          levelId,
          parentId,
        })),
      );
    await more(1, 200);
    const page = await listStudents(fx.db, viewer, miami, { q: "زحمة" });
    expect(page.rows).toHaveLength(200);
    expect(page.truncated).toBe(false);

    await more(200, 201);
    const over = await listStudents(fx.db, viewer, miami, { q: "زحمة" });
    expect(over.rows).toHaveLength(200);
    expect(over.truncated).toBe(true);
    // By name: the first 200 show, the 201st is the one left out.
    expect(over.rows.at(-1)?.fullName).toBe("زحمة 199");
  });
});

describe("getStudent", () => {
  it("returns the fields, the parent with siblings, cards, enrolments and logins", async () => {
    const parent = await makeParent(fx, "miami", { name: "أم سارة", phone: "01022223333" });
    const s = await makeStudent(fx, "miami", { name: "سارة", parentId: parent.id });
    const sibling = await makeStudent(fx, "miami", { name: "عمر", parentId: parent.id });
    const deletedSibling = await makeStudent(fx, "miami", { name: "محذوف", parentId: parent.id });
    await fx.db.update(students).set({ deletedAt: new Date() }).where(eq(students.id, deletedSibling.id));
    const g = await makeGroup(fx, "miami", { monthlyFee: 25000 });
    await enrol(s.id, g.id, "2026-03-01");
    const loginId = await makeLogin(fx, "miami", { studentId: s.id }, `m${s.code.slice(2)}`);
    const parentLoginId = await makeLogin(fx, "miami", { parentId: parent.id }, "m01022223333");

    const d = await getStudent(fx.db, viewer, miami, s.id);
    expect(d).toMatchObject({
      id: s.id,
      code: s.code,
      fullName: "سارة",
      levelId: s.levelId,
      status: "active",
      deleted: false,
      parent: { id: parent.id, name: "أم سارة", phone: "01022223333", phone2: null },
      login: { userId: loginId, username: `m${s.code.slice(2)}`, banned: false },
      parentLogin: { userId: parentLoginId, username: "m01022223333", banned: false },
    });
    expect(d.levelName).toBeTruthy();
    expect(d.parent.siblings).toEqual([{ id: sibling.id, fullName: "عمر", code: sibling.code }]);
    expect(d.cards).toEqual([
      { code: s.code, status: "active", retiredReason: null, assignedAt: expect.any(Date), retiredAt: null },
    ]);
    expect(d.enrollments).toHaveLength(1);
    expect(d.enrollments[0]).toMatchObject({
      groupId: g.id,
      startDate: "2026-03-01",
      endDate: null,
      monthlyFeeOverride: null,
      groupFee: 25000,
    });
    expect(d.enrollments[0].group.startTime).toBe("15:00");
  });

  it("getStudent of a Seouf student from Miami → NotFoundError", async () => {
    const s = await makeStudent(fx, "seouf");
    expect(await failure(getStudent(fx.db, owner, miami, s.id))).toBeInstanceOf(NotFoundError);
    expect(await failure(getStudent(fx.db, owner, miami, "not-a-uuid"))).toBeInstanceOf(NotFoundError);
    expect((await getStudent(fx.db, owner, seouf, s.id)).id).toBe(s.id);
    expect((await getStudent(fx.db, owner, all, s.id)).id).toBe(s.id);
  });

  it("a hidden student is not found; a deleted one is, marked deleted", async () => {
    const hidden = await makeStudent(fx, "miami");
    const [cleanup] = await fx.db
      .insert(termCleanups)
      .values({ centerId: fx.miamiId, purgeAfter: new Date(Date.now() + 864e5) })
      .returning();
    await fx.db.update(students).set({ cleanupId: cleanup.id }).where(eq(students.id, hidden.id));
    expect(await failure(getStudent(fx.db, owner, miami, hidden.id))).toBeInstanceOf(NotFoundError);
    const deleted = await makeStudent(fx, "miami");
    await fx.db.update(students).set({ deletedAt: new Date() }).where(eq(students.id, deleted.id));
    expect((await getStudent(fx.db, owner, miami, deleted.id)).deleted).toBe(true);
  });
});

describe("updateStudent", () => {
  it("linking a deleted or hidden parent is not found, and nothing changes", async () => {
    const s = await makeStudent(fx, "miami");
    const deleted = await makeParent(fx, "miami", { name: "محذوف", phone: "01031310001" });
    await fx.db.update(parents).set({ deletedAt: new Date() }).where(eq(parents.id, deleted.id));
    const hidden = await makeParent(fx, "miami", { name: "مخفي", phone: "01031310002" });
    const [cleanup] = await fx.db
      .insert(termCleanups)
      .values({ centerId: fx.miamiId, purgeAfter: new Date(Date.now() + 864e5) })
      .returning();
    await fx.db.update(parents).set({ cleanupId: cleanup.id }).where(eq(parents.id, hidden.id));
    for (const parentId of [deleted.id, hidden.id]) {
      const err = await failure(
        updateStudent(fx.db, editor, miami, s.id, { fullName: "x", levelId: s.levelId, parent: { mode: "link", parentId } }),
      );
      expect(err, parentId).toBeInstanceOf(NotFoundError);
    }
    const [row] = await fx.db.select().from(students).where(eq(students.id, s.id));
    expect(row.parentId).toBe(s.parentId);
    expect(await fx.db.select().from(activityLog).where(eq(activityLog.entityId, s.id))).toEqual([]);
  });

  it("changes the fields and the parent link, never the code, and records one activity row", async () => {
    const s = await makeStudent(fx, "miami", { name: "قديم" });
    const other = await makeParent(fx, "miami", { name: "أب تاني", phone: "01044445555" });
    await updateStudent(fx.db, editor, miami, s.id, {
      code: "M-999998",
      fullName: "جديد",
      levelId: s.levelId,
      parent: { mode: "link", parentId: other.id },
      notes: "ملاحظة",
    });
    const [row] = await fx.db.select().from(students).where(eq(students.id, s.id));
    expect(row).toMatchObject({ code: s.code, fullName: "جديد", parentId: other.id, notes: "ملاحظة" });

    // A new parent through the edit; a phone already used is refused with its id.
    const err = await failure(
      updateStudent(fx.db, editor, miami, s.id, {
        fullName: "جديد",
        levelId: s.levelId,
        parent: { mode: "new", name: "حد", phone: "0104 444 5555" },
      }),
    );
    expect((err as ValidationError).payload).toEqual({ code: "parentPhoneTaken", params: { parentId: other.id } });
    await updateStudent(fx.db, editor, miami, s.id, {
      fullName: "جديد",
      levelId: s.levelId,
      parent: { mode: "new", name: "أب جديد", phone: "01066667777" },
    });
    const [after] = await fx.db
      .select({ phone: parents.phone })
      .from(students)
      .innerJoin(parents, eq(parents.id, students.parentId))
      .where(eq(students.id, s.id));
    expect(after.phone).toBe("01066667777");
    const log = await fx.db.select().from(activityLog).where(eq(activityLog.entityId, s.id));
    expect(log.map((l) => l.action)).toEqual(["student.update", "student.update"]);

    expect(await failure(updateStudent(fx.db, viewer, miami, s.id, { fullName: "x", levelId: s.levelId, parent: { mode: "link", parentId: other.id } }))).toBeInstanceOf(ForbiddenError);
    const seoufStudent = await makeStudent(fx, "seouf");
    expect(
      await failure(
        updateStudent(fx.db, owner, miami, seoufStudent.id, {
          fullName: "x",
          levelId: s.levelId,
          parent: { mode: "link", parentId: other.id },
        }),
      ),
    ).toBeInstanceOf(NotFoundError);
  });
});

describe("setStudentActive, deleteStudent, restoreStudent", () => {
  it("setStudentActive(false) ends open enrolments today and bans the login with student-inactive; true lifts only that reason", async () => {
    const s = await makeStudent(fx, "miami");
    const g1 = await makeGroup(fx, "miami");
    const g2 = await makeGroup(fx, "miami");
    const g3 = await makeGroup(fx, "miami");
    const open = await enrol(s.id, g1.id);
    const ended = await enrol(s.id, g2.id);
    await fx.db.update(enrollments).set({ endDate: "2026-02-01" }).where(eq(enrollments.id, ended.id));
    // Starts after today: ended on its own start date, never before it.
    const future = await enrol(s.id, g3.id, "2099-01-01");
    const loginId = await makeLogin(fx, "miami", { studentId: s.id }, `m${s.code.slice(2)}`);
    await fx.db.insert(session).values({ id: "s-inactive", token: "t-inactive", userId: loginId, expiresAt: new Date(Date.now() + 864e5) });

    await setStudentActive(fx.db, editor, miami, s.id, false);
    const today = cairoDate(new Date());
    const byId = async (id: string) => (await fx.db.select().from(enrollments).where(eq(enrollments.id, id)))[0];
    expect((await byId(open.id)).endDate).toBe(today);
    expect((await byId(ended.id)).endDate).toBe("2026-02-01");
    expect((await byId(future.id)).endDate).toBe("2099-01-01");
    expect((await fx.db.select().from(students).where(eq(students.id, s.id)))[0].status).toBe("inactive");
    expect(await userRow(loginId)).toMatchObject({ banned: true, banReason: "student-inactive" });
    expect(await fx.db.select().from(session).where(eq(session.userId, loginId))).toEqual([]);

    await setStudentActive(fx.db, editor, miami, s.id, true);
    expect((await fx.db.select().from(students).where(eq(students.id, s.id)))[0].status).toBe("active");
    expect(await userRow(loginId)).toMatchObject({ banned: false, banReason: null });
    // Enrolments stay ended.
    expect((await byId(open.id)).endDate).toBe(today);

    // Another ban is never overwritten, nor lifted.
    await fx.db.update(user).set({ banned: true, banReason: "deactivated" }).where(eq(user.id, loginId));
    await setStudentActive(fx.db, editor, miami, s.id, false);
    expect(await userRow(loginId)).toMatchObject({ banned: true, banReason: "deactivated" });
    await setStudentActive(fx.db, editor, miami, s.id, true);
    expect(await userRow(loginId)).toMatchObject({ banned: true, banReason: "deactivated" });

    const log = await fx.db.select().from(activityLog).where(eq(activityLog.entityId, s.id));
    expect(log.map((l) => l.action)).toEqual([
      "student.deactivate",
      "student.activate",
      "student.deactivate",
      "student.activate",
    ]);
    expect(await failure(setStudentActive(fx.db, viewer, miami, s.id, false))).toBeInstanceOf(ForbiddenError);
  });

  it("deleteStudent then restoreStudent: enrolments stay ended, login ban lifted", async () => {
    const deleter = await makeActor(fx, {
      role: "staff",
      center: "miami",
      username: "mdeleter",
      permissions: ["students.view", "students.delete"],
    });
    const s = await makeStudent(fx, "miami");
    const g = await makeGroup(fx, "miami");
    const e = await enrol(s.id, g.id);
    const loginId = await makeLogin(fx, "miami", { studentId: s.id }, `m${s.code.slice(2)}`);
    await fx.db
      .insert(session)
      .values({ id: "s-deleted", token: "t-deleted", userId: loginId, expiresAt: new Date(Date.now() + 864e5) });

    expect(await failure(deleteStudent(fx.db, editor, miami, s.id))).toBeInstanceOf(ForbiddenError);
    expect(await fx.db.select().from(session).where(eq(session.userId, loginId))).toHaveLength(1);
    await deleteStudent(fx.db, deleter, miami, s.id);
    // The login is signed out at once.
    expect(await fx.db.select().from(session).where(eq(session.userId, loginId))).toEqual([]);
    const [row] = await fx.db.select().from(students).where(eq(students.id, s.id));
    expect(row.deletedAt).not.toBeNull();
    const today = cairoDate(new Date());
    expect((await fx.db.select().from(enrollments).where(eq(enrollments.id, e.id)))[0].endDate).toBe(today);
    expect(await userRow(loginId)).toMatchObject({ banned: true, banReason: "student-deleted" });
    // The card stays active (it scans as a deleted student).
    expect((await fx.db.select().from(studentCards).where(eq(studentCards.id, s.cardId)))[0].status).toBe("active");

    await restoreStudent(fx.db, deleter, miami, s.id);
    const [back] = await fx.db.select().from(students).where(eq(students.id, s.id));
    expect(back.deletedAt).toBeNull();
    expect((await fx.db.select().from(enrollments).where(eq(enrollments.id, e.id)))[0].endDate).toBe(today);
    expect(await userRow(loginId)).toMatchObject({ banned: false, banReason: null });

    const log = await fx.db.select().from(activityLog).where(eq(activityLog.entityId, s.id));
    expect(log.map((l) => l.action)).toEqual(["student.delete", "student.restore"]);
  });

  it("an inactive student's login stays banned through a delete and restore", async () => {
    const s = await makeStudent(fx, "miami");
    const loginId = await makeLogin(fx, "miami", { studentId: s.id }, `m${s.code.slice(2)}`);
    await setStudentActive(fx.db, owner, miami, s.id, false);
    await deleteStudent(fx.db, owner, miami, s.id);
    await restoreStudent(fx.db, owner, miami, s.id);
    expect(await userRow(loginId)).toMatchObject({ banned: true, banReason: "student-inactive" });
    await setStudentActive(fx.db, owner, miami, s.id, true);
    expect(await userRow(loginId)).toMatchObject({ banned: false, banReason: null });
  });

  it("restoring a student whose parent was deleted brings the parent back", async () => {
    const parent = await makeParent(fx, "miami", { name: "أب", phone: "01077778888" });
    const s = await makeStudent(fx, "miami", { parentId: parent.id });
    await deleteStudent(fx.db, owner, miami, s.id);
    await fx.db.update(parents).set({ deletedAt: new Date() }).where(eq(parents.id, parent.id));
    await restoreStudent(fx.db, owner, miami, s.id);
    expect((await fx.db.select().from(parents).where(eq(parents.id, parent.id)))[0].deletedAt).toBeNull();
    const parentLog = await fx.db.select().from(activityLog).where(eq(activityLog.entityId, parent.id));
    expect(parentLog.map((l) => [l.action, l.centerId, l.userId])).toEqual([["parent.restore", fx.miamiId, owner.userId]]);

    // Unless the phone now belongs to another family: then the restore is refused.
    const s2 = await makeStudent(fx, "miami", { parentId: parent.id });
    await deleteStudent(fx.db, owner, miami, s2.id);
    await deleteStudent(fx.db, owner, miami, s.id);
    await fx.db.update(parents).set({ deletedAt: new Date() }).where(eq(parents.id, parent.id));
    const newcomer = await makeParent(fx, "miami", { name: "جديد", phone: "01077778888" });
    const err = await failure(restoreStudent(fx.db, owner, miami, s2.id));
    expect((err as ValidationError).payload).toEqual({ code: "parentPhoneTaken", params: { parentId: newcomer.id } });
    expect((await fx.db.select().from(students).where(eq(students.id, s2.id)))[0].deletedAt).not.toBeNull();
  });

  it("no-op calls change nothing and record nothing: same-state setStudentActive, deleting a deleted or restoring a live student", async () => {
    const s = await makeStudent(fx, "miami");
    const actions = async () =>
      (await fx.db.select().from(activityLog).where(eq(activityLog.entityId, s.id))).map((l) => l.action);
    const row = async () => (await fx.db.select().from(students).where(eq(students.id, s.id)))[0];

    await setStudentActive(fx.db, owner, miami, s.id, true);
    await restoreStudent(fx.db, owner, miami, s.id);
    expect(await actions()).toEqual([]);

    await setStudentActive(fx.db, owner, miami, s.id, false);
    await setStudentActive(fx.db, owner, miami, s.id, false);
    expect(await actions()).toEqual(["student.deactivate"]);

    await deleteStudent(fx.db, owner, miami, s.id);
    const deletedAt = (await row()).deletedAt;
    await deleteStudent(fx.db, owner, miami, s.id);
    expect((await row()).deletedAt).toEqual(deletedAt);
    expect(await actions()).toEqual(["student.deactivate", "student.delete"]);
  });

  it("writes to another branch's or a hidden student are not found", async () => {
    const seoufStudent = await makeStudent(fx, "seouf");
    for (const write of [
      () => setStudentActive(fx.db, owner, miami, seoufStudent.id, false),
      () => deleteStudent(fx.db, owner, miami, seoufStudent.id),
      () => restoreStudent(fx.db, owner, miami, seoufStudent.id),
    ]) {
      expect(await failure(write())).toBeInstanceOf(NotFoundError);
    }
    const hidden = await makeStudent(fx, "miami");
    const [cleanup] = await fx.db
      .insert(termCleanups)
      .values({ centerId: fx.miamiId, purgeAfter: new Date(Date.now() + 864e5) })
      .returning();
    await fx.db.update(students).set({ cleanupId: cleanup.id }).where(eq(students.id, hidden.id));
    expect(await failure(deleteStudent(fx.db, owner, miami, hidden.id))).toBeInstanceOf(NotFoundError);
  });
});
