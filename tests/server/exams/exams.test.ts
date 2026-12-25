import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { activityLog, enrollments, exams, grades, groups, students } from "@/db/schema";
import { ForbiddenError, NotFoundError, ValidationError } from "@/lib/errors";
import type { Actor } from "@/server/actor";
import {
  createExam, deleteExam, examGroupOptions, examGroups, getExam, listExams, saveGrades, studentExams, updateExam,
} from "@/server/exams/exams";
import type { CenterScope } from "@/server/scope";
import { createFixture, makeActor, makeGroup, makeStudent, type Fixture, type MadeStudent } from "../../helpers/fixtures";
import { testScope } from "../../helpers/scope";
import { closeTestDb } from "../../helpers/test-db";

let fx: Fixture;
let manager: Actor;
let owner: Actor;
let viewer: Actor;
let miami: CenterScope;
let seouf: CenterScope;
let all: CenterScope;
let groupId: string;
let seoufGroup: string;
let a: MadeStudent;
let b: MadeStudent;
let left: MadeStudent;
let outsider: MadeStudent;
let examId: string;

const DATE = "2026-12-12";
const enroll = (studentId: string, endDate: string | null = null) =>
  fx.db.insert(enrollments).values({ centerId: fx.miamiId, groupId, studentId, startDate: "2026-12-01", endDate });
const score = (s: MadeStudent, n: number | null, absent = false) => ({ studentId: s.id, score: n, absent });
const input = (over = {}) => ({ title: "الوحدة الأولى", date: DATE, maxScore: 20, groupId, ...over });
const logged = async () => (await fx.db.select({ a: activityLog.action }).from(activityLog)).map((r) => r.a);

beforeAll(async () => {
  fx = await createFixture();
  manager = await makeActor(fx, { role: "manager", center: "miami", username: "mgr" });
  owner = await makeActor(fx, { role: "owner", username: "owner1" });
  viewer = await makeActor(fx, { role: "staff", center: "miami", username: "viewer", permissions: ["exams.view"] });
  miami = await testScope(fx, fx.miamiId);
  seouf = await testScope(fx, fx.seoufId);
  all = await testScope(fx, "all");
  groupId = (await makeGroup(fx, "miami")).id;
  seoufGroup = (await makeGroup(fx, "seouf")).id;
  a = await makeStudent(fx, "miami", { name: "أحمد" });
  b = await makeStudent(fx, "miami", { name: "بسمة" });
  left = await makeStudent(fx, "miami", { name: "تامر" });
  outsider = await makeStudent(fx, "miami", { name: "ثريا" });
  await enroll(a.id);
  await enroll(b.id);
  await enroll(left.id, "2026-12-10");
});
beforeEach(async () => {
  await fx.db.delete(exams);
  await fx.db.delete(activityLog);
  examId = (await createExam(fx.db, manager, miami, input())).id;
});
afterAll(async () => {
  await closeTestDb(fx.db);
});

describe("adding and changing an exam", () => {
  it("adds it to a running group of the branch, and logs it", async () => {
    expect((await listExams(fx.db, manager, miami))[0]).toMatchObject({
      id: examId, title: "الوحدة الأولى", date: DATE, maxScore: 20, graded: 0, absent: 0, average: null,
    });
    expect(await logged()).toEqual(["exam.create"]);
  });

  it("refuses another branch's group, a stopped one, and bad fields", async () => {
    await expect(createExam(fx.db, manager, miami, input({ groupId: seoufGroup }))).rejects.toBeInstanceOf(NotFoundError);
    const stopped = (await makeGroup(fx, "miami", { active: false })).id;
    await expect(createExam(fx.db, manager, miami, input({ groupId: stopped }))).rejects.toMatchObject({
      fieldErrors: { groupId: { code: "groupInactive" } },
    });
    for (const bad of [{ title: " " }, { maxScore: 0 }, { maxScore: 1001 }, { maxScore: 10.123 }, { date: "2026-02-30" }]) {
      const key = Object.keys(bad)[0];
      await expect(createExam(fx.db, manager, miami, input(bad)), key).rejects.toMatchObject({ fieldErrors: { [key]: {} } });
    }
    // Everything missing is named at once.
    await expect(createExam(fx.db, manager, miami, input({ groupId: "", title: "", maxScore: 0 }))).rejects.toMatchObject({
      fieldErrors: { groupId: { code: "required" }, title: { code: "required" }, maxScore: { code: "maxScoreRange" } },
    });
    expect((await examGroupOptions(fx.db, manager, miami)).map((g) => g.id)).not.toContain(stopped);
    await expect(createExam(fx.db, owner, all, input())).rejects.toBeInstanceOf(ForbiddenError);
  });

  it("changes it, but never below a score already given", async () => {
    await saveGrades(fx.db, manager, miami, examId, [score(a, 18.5)]);
    await expect(updateExam(fx.db, manager, miami, examId, input({ maxScore: 18 }))).rejects.toMatchObject({
      fieldErrors: { maxScore: { code: "maxBelowScore", params: { score: 18.5 } } },
    });
    await updateExam(fx.db, manager, miami, examId, input({ title: "جديد", maxScore: 18.5 }));
    expect((await listExams(fx.db, manager, miami))[0]).toMatchObject({ title: "جديد", maxScore: 18.5 });
    await fx.db.delete(activityLog);
    await updateExam(fx.db, manager, miami, examId, input({ title: "جديد", maxScore: 18.5 }));
    expect(await logged()).toEqual([]);
  });

  it("deletes it with its grades", async () => {
    await saveGrades(fx.db, manager, miami, examId, [score(a, 5)]);
    await deleteExam(fx.db, manager, miami, examId);
    expect(await fx.db.select().from(grades)).toEqual([]);
    expect(await logged()).toContain("exam.delete");
    await expect(getExam(fx.db, manager, miami, examId)).rejects.toBeInstanceOf(NotFoundError);
  });
});

describe("the grade sheet", () => {
  const sheet = async () => (await getExam(fx.db, manager, miami, examId)).rows.map((r) => [r.name, r.score, r.absent]);

  it("lists who was in the group on the exam's day", async () => {
    expect(await sheet()).toEqual([["أحمد", null, false], ["بسمة", null, false]]);
  });

  it("saves scores, absences and clearing, touching only the rows sent", async () => {
    expect(await saveGrades(fx.db, manager, miami, examId, [score(a, 17.25), score(b, null, true)])).toEqual({ changed: 2 });
    expect(await saveGrades(fx.db, manager, miami, examId, [score(b, 0)])).toEqual({ changed: 1 });
    expect(await sheet()).toEqual([["أحمد", 17.25, false], ["بسمة", 0, false]]);
    expect((await listExams(fx.db, manager, miami))[0]).toMatchObject({ graded: 2, absent: 0, average: 8.625 });
    await saveGrades(fx.db, manager, miami, examId, [score(b, null)]);
    expect(await sheet()).toEqual([["أحمد", 17.25, false], ["بسمة", null, false]]);
  });

  it("changes and logs nothing when saved again", async () => {
    await saveGrades(fx.db, manager, miami, examId, [score(a, 10)]);
    await fx.db.delete(activityLog);
    expect(await saveGrades(fx.db, manager, miami, examId, [score(a, 10), score(b, null)])).toEqual({ changed: 0 });
    expect(await logged()).toEqual([]);
  });

  it("refuses the whole save for one bad score, naming the student", async () => {
    await expect(saveGrades(fx.db, manager, miami, examId, [score(a, 10), score(b, 20.5)])).rejects.toMatchObject({
      fieldErrors: { [b.id]: { code: "scoreRange", params: { max: 20 } } },
    });
    for (const bad of [-1, 1.234, Number.NaN]) {
      await expect(saveGrades(fx.db, manager, miami, examId, [score(a, bad)])).rejects.toBeInstanceOf(ValidationError);
    }
    await expect(saveGrades(fx.db, manager, miami, examId, [score(a, 5, true)])).rejects.toBeInstanceOf(ValidationError);
    await expect(saveGrades(fx.db, manager, miami, examId, [score(a, 5), score(a, 6)])).rejects.toBeInstanceOf(ValidationError);
    expect(await sheet()).toEqual([["أحمد", null, false], ["بسمة", null, false]]);
  });

  it("refuses a student who wasn't in the group, but keeps one graded who then left", async () => {
    for (const s of [outsider, left]) {
      await expect(saveGrades(fx.db, manager, miami, examId, [score(s, 5)])).rejects.toBeInstanceOf(NotFoundError);
    }
    await saveGrades(fx.db, manager, miami, examId, [score(b, 9)]);
    await fx.db.update(enrollments).set({ endDate: DATE }).where(eq(enrollments.studentId, b.id));
    try {
      expect(await sheet()).toEqual([["أحمد", null, false], ["بسمة", 9, false]]);
      expect(await saveGrades(fx.db, manager, miami, examId, [score(b, 11)])).toEqual({ changed: 1 });
    } finally {
      await fx.db.update(enrollments).set({ endDate: null }).where(eq(enrollments.studentId, b.id));
    }
  });

  it("keeps both results when two people save different students at once", async () => {
    await Promise.all([
      saveGrades(fx.db, manager, miami, examId, [score(a, 12)]),
      saveGrades(fx.db, owner, miami, examId, [score(b, 13)]),
    ]);
    expect(await sheet()).toEqual([["أحمد", 12, false], ["بسمة", 13, false]]);
  });
});

describe("who sees and does what", () => {
  it("keeps branches apart", async () => {
    expect(await listExams(fx.db, owner, seouf)).toEqual([]);
    expect(await examGroups(fx.db, owner, seouf)).toEqual([]);
    await expect(getExam(fx.db, owner, seouf, examId)).rejects.toBeInstanceOf(NotFoundError);
    await expect(saveGrades(fx.db, owner, seouf, examId, [score(a, 1)])).rejects.toBeInstanceOf(NotFoundError);
    await expect(deleteExam(fx.db, owner, seouf, examId)).rejects.toBeInstanceOf(NotFoundError);
    expect(await listExams(fx.db, owner, all)).toHaveLength(1);
    await expect(getExam(fx.db, manager, miami, "nope")).rejects.toBeInstanceOf(NotFoundError);
  });

  it("lets a viewer look and nothing else", async () => {
    expect((await getExam(fx.db, viewer, miami, examId)).rows).toHaveLength(2);
    await expect(createExam(fx.db, viewer, miami, input())).rejects.toBeInstanceOf(ForbiddenError);
    await expect(updateExam(fx.db, viewer, miami, examId, input())).rejects.toBeInstanceOf(ForbiddenError);
    await expect(deleteExam(fx.db, viewer, miami, examId)).rejects.toBeInstanceOf(ForbiddenError);
    await expect(saveGrades(fx.db, viewer, miami, examId, [])).rejects.toBeInstanceOf(ForbiddenError);
    const none = await makeActor(fx, { role: "staff", center: "miami", username: "none", permissions: ["rooms.view"] });
    await expect(listExams(fx.db, none, miami)).rejects.toBeInstanceOf(ForbiddenError);
    await expect(studentExams(fx.db, none, miami, a.id)).rejects.toBeInstanceOf(ForbiddenError);
  });

  it("filters the list by group and day", async () => {
    expect(await listExams(fx.db, manager, miami, { groupId, from: DATE, to: DATE })).toHaveLength(1);
    expect(await listExams(fx.db, manager, miami, { from: "2026-12-13" })).toEqual([]);
    expect(await listExams(fx.db, manager, miami, { groupId: seoufGroup })).toEqual([]);
    expect((await examGroups(fx.db, manager, miami)).map((g) => g.id)).toEqual([groupId]);
  });

  it("gives a student's own results, newest first", async () => {
    const second = (await createExam(fx.db, manager, miami, input({ title: "الثانية", date: "2026-12-19" }))).id;
    await saveGrades(fx.db, manager, miami, examId, [score(a, 15)]);
    await saveGrades(fx.db, manager, miami, second, [score(a, null, true)]);
    expect((await studentExams(fx.db, manager, miami, a.id)).map((r) => [r.title, r.score, r.absent])).toEqual([
      ["الثانية", null, true],
      ["الوحدة الأولى", 15, false],
    ]);
    expect(await studentExams(fx.db, manager, miami, b.id)).toEqual([]);
    await expect(studentExams(fx.db, owner, seouf, a.id)).rejects.toBeInstanceOf(NotFoundError);
  });
});

describe("the database's own rules", () => {
  it("goes with a deleted student, and holds a group in place", async () => {
    const s = await makeStudent(fx, "miami", { name: "مؤقت" });
    await fx.db.insert(grades).values({ centerId: fx.miamiId, examId, studentId: s.id, score: 3 });
    await expect(fx.db.insert(grades).values({ centerId: fx.miamiId, examId, studentId: a.id, score: 3, absent: true })).rejects.toThrow();
    await expect(fx.db.insert(grades).values({ centerId: fx.seoufId, examId, studentId: a.id, score: 3 })).rejects.toThrow();
    await expect(fx.db.delete(groups).where(eq(groups.id, groupId))).rejects.toThrow();
    expect(await fx.db.select().from(students).where(eq(students.id, s.id))).toHaveLength(1);
  });
});
