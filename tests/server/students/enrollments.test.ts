import { and, eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { activityLog, enrollments, students, termCleanups } from "@/db/schema";
import { cairoDate } from "@/lib/cairo-today";
import { ForbiddenError, NotFoundError, ValidationError } from "@/lib/errors";
import type { Actor } from "@/server/actor";
import type { CenterScope } from "@/server/scope";
import { deleteGroup } from "@/server/setup/groups";
import { deleteLevel } from "@/server/setup/levels";
import {
  endEnrollment,
  enrollStudent,
  feeOverrideFromPounds,
  groupOccupancy,
  groupRoster,
  setEnrollmentFee,
} from "@/server/students/enrollments";
import { enrolCandidates, getStudent } from "@/server/students/student-reads";
import { deleteStudent, setStudentActive } from "@/server/students/students";
import {
  createFixture,
  makeActor,
  makeBatch,
  makeGroup,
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

async function code(p: Promise<unknown>) {
  const err = await failure(p);
  expect(err).toBeInstanceOf(ValidationError);
  return (err as ValidationError).payload.code;
}

/** The code of one field's error (input validation throws "invalid" with per-field codes). */
async function fieldCode(p: Promise<unknown>, field: string) {
  const err = await failure(p);
  expect(err).toBeInstanceOf(ValidationError);
  return (err as ValidationError).fieldErrors?.[field]?.code;
}

async function rowOf(id: string) {
  const [row] = await fx.db.select().from(enrollments).where(eq(enrollments.id, id));
  return row;
}

async function hide(studentId: string) {
  const [cleanup] = await fx.db
    .insert(termCleanups)
    .values({ centerId: fx.miamiId, purgeAfter: new Date(Date.now() + 7 * 864e5) })
    .returning();
  await fx.db.update(students).set({ cleanupId: cleanup.id }).where(eq(students.id, studentId));
}

/** `count` active Miami students sharing one level and parent, inserted directly (fast). */
async function manyStudents(count: number): Promise<string[]> {
  const batch = await makeBatch(fx, "miami", count);
  const first = await makeStudent(fx, "miami", { code: batch.codes[0] });
  const rest = await fx.db
    .insert(students)
    .values(
      batch.codes.slice(1).map((c, i) => ({
        centerId: fx.miamiId,
        code: c,
        fullName: `طالب كتير ${i}`,
        levelId: first.levelId,
        parentId: first.parentId,
      })),
    )
    .returning({ id: students.id });
  return [first.id, ...rest.map((r) => r.id)];
}

describe("enrollStudent", () => {
  it("enrolls, refuses a second open enrolment (alreadyEnrolled), allows re-enrolment after ending", async () => {
    const group = await makeGroup(fx, "miami");
    const student = await makeStudent(fx, "miami");
    const today = cairoDate(new Date());

    const { id } = await enrollStudent(fx.db, editor, miami, student.id, { groupId: group.id });
    const row = await rowOf(id);
    expect(row).toMatchObject({
      centerId: fx.miamiId,
      studentId: student.id,
      groupId: group.id,
      startDate: today,
      endDate: null,
      monthlyFeeOverride: null,
      createdBy: editor.userId,
    });
    const log = await fx.db
      .select()
      .from(activityLog)
      .where(and(eq(activityLog.entityId, student.id), eq(activityLog.action, "enrollment.create")));
    expect(log).toHaveLength(1);
    expect(log[0].centerId).toBe(fx.miamiId);

    expect(await code(enrollStudent(fx.db, editor, miami, student.id, { groupId: group.id }))).toBe("alreadyEnrolled");

    await endEnrollment(fx.db, editor, miami, id, {});
    const again = await enrollStudent(fx.db, editor, miami, student.id, {
      groupId: group.id,
      startDate: "2027-02-01",
      monthlyFeeOverride: 15000,
    });
    expect(await rowOf(again.id)).toMatchObject({ startDate: "2027-02-01", endDate: null, monthlyFeeOverride: 15000 });

    // The profile reads every enrolment, open and ended, newest start first.
    const detail = await getStudent(fx.db, viewer, miami, student.id);
    expect(detail.enrollments.map((e) => [e.id, e.endDate === null])).toEqual([
      [again.id, true],
      [id, false],
    ]);
    expect(detail.enrollments[0]).toMatchObject({ groupId: group.id, groupFee: 20000, monthlyFeeOverride: 15000 });
    expect(detail.enrollments[0].group.startTime).toBe("15:00");
  });

  it("refuses inactive and deleted students (studentNotActive) and inactive groups (groupInactive)", async () => {
    const group = await makeGroup(fx, "miami");
    const inactive = await makeStudent(fx, "miami");
    await setStudentActive(fx.db, owner, miami, inactive.id, false);
    expect(await code(enrollStudent(fx.db, editor, miami, inactive.id, { groupId: group.id }))).toBe("studentNotActive");

    const deleted = await makeStudent(fx, "miami");
    await deleteStudent(fx.db, owner, miami, deleted.id);
    expect(await code(enrollStudent(fx.db, editor, miami, deleted.id, { groupId: group.id }))).toBe("studentNotActive");

    const hidden = await makeStudent(fx, "miami");
    await hide(hidden.id);
    expect(await failure(enrollStudent(fx.db, editor, miami, hidden.id, { groupId: group.id }))).toBeInstanceOf(
      NotFoundError,
    );

    const closed = await makeGroup(fx, "miami", { active: false });
    const ok = await makeStudent(fx, "miami");
    expect(await code(enrollStudent(fx.db, editor, miami, ok.id, { groupId: closed.id }))).toBe("groupInactive");
  });

  it("a Seouf group id from a Miami actor → NotFoundError", async () => {
    const seoufGroup = await makeGroup(fx, "seouf");
    const student = await makeStudent(fx, "miami");
    expect(
      await failure(enrollStudent(fx.db, editor, miami, student.id, { groupId: seoufGroup.id })),
    ).toBeInstanceOf(NotFoundError);
    // Even the owner in "all branches" can't put a Miami student in a Seouf group.
    expect(await failure(enrollStudent(fx.db, owner, all, student.id, { groupId: seoufGroup.id }))).toBeInstanceOf(
      NotFoundError,
    );
    // A Miami student through a Seouf scope is not found either.
    const miamiGroup = await makeGroup(fx, "miami");
    expect(await failure(enrollStudent(fx.db, owner, seouf, student.id, { groupId: miamiGroup.id }))).toBeInstanceOf(
      NotFoundError,
    );
    expect(await failure(groupRoster(fx.db, editor, miami, seoufGroup.id))).toBeInstanceOf(NotFoundError);
    expect(await fx.db.select().from(enrollments).where(eq(enrollments.studentId, student.id))).toHaveLength(0);
  });

  it("needs students.edit; validates the start date and the fee", async () => {
    const group = await makeGroup(fx, "miami");
    const student = await makeStudent(fx, "miami");
    expect(await failure(enrollStudent(fx.db, viewer, miami, student.id, { groupId: group.id }))).toBeInstanceOf(
      ForbiddenError,
    );
    expect(
      await fieldCode(enrollStudent(fx.db, editor, miami, student.id, { groupId: group.id, startDate: "2027-02-30" }), "startDate"),
    ).toBe("invalidDate");
    expect(
      await fieldCode(
        enrollStudent(fx.db, editor, miami, student.id, { groupId: group.id, monthlyFeeOverride: -1 }),
        "monthlyFeeOverride",
      ),
    ).toBe("invalidAmount");
    expect(await failure(enrollStudent(fx.db, editor, miami, student.id, { groupId: "nope" }))).toBeInstanceOf(
      NotFoundError,
    );
  });
});

describe("endEnrollment", () => {
  it("endEnrollment defaults to Cairo today; endDate before start → endBeforeStart", async () => {
    const group = await makeGroup(fx, "miami");
    const student = await makeStudent(fx, "miami");
    const { id } = await enrollStudent(fx.db, editor, miami, student.id, { groupId: group.id, startDate: "2026-01-10" });

    expect(await code(endEnrollment(fx.db, editor, miami, id, { endDate: "2026-01-09" }))).toBe("endBeforeStart");
    expect((await rowOf(id)).endDate).toBeNull();

    await endEnrollment(fx.db, editor, miami, id, {});
    expect((await rowOf(id)).endDate).toBe(cairoDate(new Date()));
    const log = await fx.db
      .select()
      .from(activityLog)
      .where(and(eq(activityLog.entityId, student.id), eq(activityLog.action, "enrollment.end")));
    expect(log).toHaveLength(1);

    // Already ended: nothing changes, nothing is recorded.
    await endEnrollment(fx.db, editor, miami, id, { endDate: "2026-12-31" });
    expect((await rowOf(id)).endDate).toBe(cairoDate(new Date()));
    expect(
      await fx.db
        .select()
        .from(activityLog)
        .where(and(eq(activityLog.entityId, student.id), eq(activityLog.action, "enrollment.end"))),
    ).toHaveLength(1);
  });

  it("an explicit end date on the start date is allowed; a future enrolment ends on its start date by default", async () => {
    const group = await makeGroup(fx, "miami");
    const student = await makeStudent(fx, "miami");
    const a = await enrollStudent(fx.db, editor, miami, student.id, { groupId: group.id, startDate: "2026-03-01" });
    await endEnrollment(fx.db, editor, miami, a.id, { endDate: "2026-03-01" });
    expect((await rowOf(a.id)).endDate).toBe("2026-03-01");

    const b = await enrollStudent(fx.db, editor, miami, student.id, { groupId: group.id, startDate: "2099-01-01" });
    await endEnrollment(fx.db, editor, miami, b.id, {});
    expect((await rowOf(b.id)).endDate).toBe("2099-01-01");
  });

  it("is scoped and needs students.edit", async () => {
    const group = await makeGroup(fx, "miami");
    const student = await makeStudent(fx, "miami");
    const { id } = await enrollStudent(fx.db, editor, miami, student.id, { groupId: group.id });
    expect(await failure(endEnrollment(fx.db, viewer, miami, id, {}))).toBeInstanceOf(ForbiddenError);
    expect(await failure(endEnrollment(fx.db, owner, seouf, id, {}))).toBeInstanceOf(NotFoundError);
    expect(await failure(setEnrollmentFee(fx.db, owner, seouf, id, { monthlyFeeOverride: 0 }))).toBeInstanceOf(
      NotFoundError,
    );
    expect((await rowOf(id)).endDate).toBeNull();
  });
});

describe("setEnrollmentFee", () => {
  it("fee override 150.50 pounds stores 15050; null clears it", async () => {
    const group = await makeGroup(fx, "miami");
    const student = await makeStudent(fx, "miami");
    const { id } = await enrollStudent(fx.db, editor, miami, student.id, { groupId: group.id });

    expect(feeOverrideFromPounds("150.50")).toBe(15050);
    expect(feeOverrideFromPounds("abc")).toBeNaN(); // not money: the service refuses it
    expect(feeOverrideFromPounds("")).toBeNull();
    expect(feeOverrideFromPounds(undefined)).toBeNull();

    await setEnrollmentFee(fx.db, editor, miami, id, { monthlyFeeOverride: feeOverrideFromPounds("150.50") });
    expect((await rowOf(id)).monthlyFeeOverride).toBe(15050);
    await setEnrollmentFee(fx.db, editor, miami, id, { monthlyFeeOverride: 0 });
    expect((await rowOf(id)).monthlyFeeOverride).toBe(0);
    await setEnrollmentFee(fx.db, editor, miami, id, { monthlyFeeOverride: null });
    expect((await rowOf(id)).monthlyFeeOverride).toBeNull();

    const log = await fx.db
      .select()
      .from(activityLog)
      .where(and(eq(activityLog.entityId, student.id), eq(activityLog.action, "enrollment.fee")));
    expect(log).toHaveLength(3);

    expect(
      await fieldCode(setEnrollmentFee(fx.db, editor, miami, id, { monthlyFeeOverride: Number.NaN }), "monthlyFeeOverride"),
    ).toBe("invalidAmount");
    expect(await fieldCode(setEnrollmentFee(fx.db, editor, miami, id, {}), "monthlyFeeOverride")).toBe("invalidAmount");
    expect(await failure(setEnrollmentFee(fx.db, viewer, miami, id, { monthlyFeeOverride: 100 }))).toBeInstanceOf(
      ForbiddenError,
    );

    await endEnrollment(fx.db, editor, miami, id, {});
    expect(await code(setEnrollmentFee(fx.db, editor, miami, id, { monthlyFeeOverride: 100 }))).toBe("enrollmentEnded");
  });
});

describe("groupRoster and groupOccupancy", () => {
  it("roster and occupancy exclude inactive, soft-deleted and clean-up-hidden students and ended enrolments", async () => {
    const group = await makeGroup(fx, "miami", { capacity: 25 });
    const parent = await makeParent(fx, "miami", { name: "ولي", phone: "01055556666" });
    const kept = await makeStudent(fx, "miami", { name: "باقي", parentId: parent.id });
    const inactive = await makeStudent(fx, "miami");
    const deleted = await makeStudent(fx, "miami");
    const hidden = await makeStudent(fx, "miami");
    const ended = await makeStudent(fx, "miami");
    const futureEnded = await makeStudent(fx, "miami");
    for (const s of [kept, inactive, deleted, hidden, ended, futureEnded]) {
      await enrollStudent(fx.db, editor, miami, s.id, { groupId: group.id, startDate: "2026-09-01" });
    }
    await setStudentActive(fx.db, owner, miami, inactive.id, false);
    await deleteStudent(fx.db, owner, miami, deleted.id);
    await hide(hidden.id);
    const [e] = await fx.db.select().from(enrollments).where(eq(enrollments.studentId, ended.id));
    await endEnrollment(fx.db, editor, miami, e.id, {});
    // R14: a future-dated enrolment ended on its own start date never shows.
    const [f] = await fx.db.select().from(enrollments).where(eq(enrollments.studentId, futureEnded.id));
    await fx.db.update(enrollments).set({ startDate: "2099-01-01", endDate: "2099-01-01" }).where(eq(enrollments.id, f.id));

    // A hidden student whose enrolment is still open (the clean-up doesn't end it) stays out too.
    const [hiddenRow] = await fx.db.select().from(enrollments).where(eq(enrollments.studentId, hidden.id));
    expect(hiddenRow.endDate).toBeNull();

    const roster = await groupRoster(fx.db, viewer, miami, group.id);
    expect(roster).toEqual([
      {
        enrollmentId: expect.any(String),
        studentId: kept.id,
        code: kept.code,
        fullName: "باقي",
        parentPhone: "01055556666",
        startDate: "2026-09-01",
        monthlyFeeOverride: null,
      },
    ]);
    const occupancy = await groupOccupancy(fx.db, miami, [group.id]);
    expect(occupancy.get(group.id)).toEqual({ enrolled: 1, capacity: 25 });
  });

  it("occupancy 32 enrolled in a 30-seat room reports {enrolled:32, capacity:30}", async () => {
    const group = await makeGroup(fx, "miami", { capacity: 30 });
    const empty = await makeGroup(fx, "miami", { capacity: 12 });
    const seoufGroup = await makeGroup(fx, "seouf", { capacity: 9 });
    const ids = await manyStudents(32);
    for (const id of ids) await enrollStudent(fx.db, editor, miami, id, { groupId: group.id });

    const occupancy = await groupOccupancy(fx.db, miami, [group.id, empty.id, seoufGroup.id, "not-a-uuid"]);
    expect(occupancy.get(group.id)).toEqual({ enrolled: 32, capacity: 30 });
    expect(occupancy.get(empty.id)).toEqual({ enrolled: 0, capacity: 12 });
    // Out of scope: absent, never counted.
    expect(occupancy.has(seoufGroup.id)).toBe(false);
    expect((await groupOccupancy(fx.db, all, [seoufGroup.id])).get(seoufGroup.id)).toEqual({ enrolled: 0, capacity: 9 });
    expect((await groupOccupancy(fx.db, miami, [])).size).toBe(0);

    expect(await groupRoster(fx.db, viewer, miami, group.id)).toHaveLength(32);
  });

  it("the roster needs students.view", async () => {
    const group = await makeGroup(fx, "miami");
    const groupsOnly = await makeActor(fx, {
      role: "staff",
      center: "miami",
      username: "mgroupsonly",
      permissions: ["groups.view"],
    });
    expect(await failure(groupRoster(fx.db, groupsOnly, miami, group.id))).toBeInstanceOf(ForbiddenError);
  });
});

describe("enrolCandidates («ضيف طالب» search)", () => {
  it("finds the group's branch's active students by ID or name and marks those already enrolled", async () => {
    const group = await makeGroup(fx, "miami");
    const batch = await makeBatch(fx, "miami", 1);
    const target = await makeStudent(fx, "miami", { name: "سلمى المرشحة", code: batch.codes[0] });
    const enrolled = await makeStudent(fx, "miami", { name: "سلمى المسجلة" });
    await enrollStudent(fx.db, editor, miami, enrolled.id, { groupId: group.id });
    const inactive = await makeStudent(fx, "miami", { name: "سلمى الموقوفة" });
    await setStudentActive(fx.db, owner, miami, inactive.id, false);
    const seoufTwin = await makeStudent(fx, "seouf", { name: "سلمى سيوف" });

    const byName = await enrolCandidates(fx.db, owner, all, group.id, "سلمى");
    expect(byName.map((c) => [c.id, c.enrolled])).toEqual(
      expect.arrayContaining([
        [target.id, false],
        [enrolled.id, true],
      ]),
    );
    expect(byName.map((c) => c.id)).not.toContain(inactive.id);
    expect(byName.map((c) => c.id)).not.toContain(seoufTwin.id);

    const byCode = await enrolCandidates(fx.db, editor, miami, group.id, target.code.toLowerCase().replace("-", ""));
    expect(byCode.map((c) => c.id)).toEqual([target.id]);
    expect(await enrolCandidates(fx.db, editor, miami, group.id, "  ")).toEqual([]);
    expect(await failure(enrolCandidates(fx.db, viewer, miami, group.id, "سلمى"))).toBeInstanceOf(ForbiddenError);
    expect(await failure(enrolCandidates(fx.db, editor, seouf, group.id, "سلمى"))).toBeInstanceOf(NotFoundError);
  });
});

describe("in-use errors", () => {
  it("deleting a group with an enrolment → groupHasStudents; a level used by a student → levelInUse", async () => {
    const group = await makeGroup(fx, "miami");
    const student = await makeStudent(fx, "miami");
    const { id } = await enrollStudent(fx.db, editor, miami, student.id, { groupId: group.id });
    await endEnrollment(fx.db, editor, miami, id, {});
    // Even an ended enrolment keeps the group: history stays.
    expect(await code(deleteGroup(fx.db, owner, miami, group.id))).toBe("groupHasStudents");

    const level = await makeStudent(fx, "miami");
    expect(await code(deleteLevel(fx.db, owner, miami, level.levelId))).toBe("levelInUse");

    // A group with no enrolments is deleted, and recorded.
    const unused = await makeGroup(fx, "miami");
    const groupsDeleter = await makeActor(fx, {
      role: "staff",
      center: "miami",
      username: "mgroupdeleter",
      permissions: ["groups.view"],
    });
    expect(await failure(deleteGroup(fx.db, groupsDeleter, miami, unused.id))).toBeInstanceOf(ForbiddenError);
    expect(await failure(deleteGroup(fx.db, owner, seouf, unused.id))).toBeInstanceOf(NotFoundError);
    await deleteGroup(fx.db, owner, miami, unused.id);
    expect(
      await fx.db
        .select()
        .from(activityLog)
        .where(and(eq(activityLog.entityId, unused.id), eq(activityLog.action, "group.delete"))),
    ).toHaveLength(1);
  });
});
