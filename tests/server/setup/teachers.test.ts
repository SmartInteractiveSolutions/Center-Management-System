import { eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { activityLog, groups, levels, rooms, subjects, teacherSubjects, teachers } from "@/db/schema";
import { ForbiddenError, NotFoundError, ValidationError } from "@/lib/errors";
import type { Actor } from "@/server/actor";
import type { CenterScope } from "@/server/scope";
import {
  createTeacher,
  deleteTeacher,
  listTeachers,
  setTeacherActive,
  updateTeacher,
} from "@/server/setup/teachers";
import { createFixture, makeActor, type Fixture } from "../../helpers/fixtures";
import { testScope } from "../../helpers/scope";

let fx: Fixture;
let owner: Actor;
let miamiManager: Actor;
let plainStaff: Actor;
let viewer: Actor;
let adder: Actor;
let editor: Actor;
let deleter: Actor;
let miami: CenterScope;
let seouf: CenterScope;
let miamiSubjectA: string;
let miamiSubjectB: string;
let seoufSubject: string;

beforeAll(async () => {
  fx = await createFixture();
  owner = await makeActor(fx, { role: "owner", username: "owner1" });
  miamiManager = await makeActor(fx, { role: "manager", center: "miami", username: "mmanager" });
  plainStaff = await makeActor(fx, { role: "staff", center: "miami", username: "mstaff" });
  viewer = await makeActor(fx, { role: "staff", center: "miami", username: "mviewer", permissions: ["teachers.view"] });
  adder = await makeActor(fx, { role: "staff", center: "miami", username: "madder", permissions: ["teachers.view", "teachers.add"] });
  editor = await makeActor(fx, { role: "staff", center: "miami", username: "meditor", permissions: ["teachers.view", "teachers.edit"] });
  deleter = await makeActor(fx, { role: "staff", center: "miami", username: "mdeleter", permissions: ["teachers.view", "teachers.delete"] });
  miami = await testScope(fx, fx.miamiId);
  seouf = await testScope(fx, fx.seoufId);
  const [a, b, c] = await fx.db
    .insert(subjects)
    .values([
      { centerId: fx.miamiId, name: "math" },
      { centerId: fx.miamiId, name: "physics" },
      { centerId: fx.seoufId, name: "seouf-math" },
    ])
    .returning();
  miamiSubjectA = a.id;
  miamiSubjectB = b.id;
  seoufSubject = c.id;
});

async function failure(p: Promise<unknown>) {
  const err = await p.then(() => null, (e: unknown) => e);
  expect(err).not.toBeNull();
  return err;
}

const base = (extra: Record<string, unknown> = {}) => ({ name: `t-${Math.random()}`, subjectIds: [], ...extra });

async function subjectIdsOf(teacherId: string) {
  const rows = await fx.db.select().from(teacherSubjects).where(eq(teacherSubjects.teacherId, teacherId));
  return rows.map((r) => r.subjectId).sort();
}

describe("teachers service", () => {
  it("normalizes an Arabic-digit phone and rejects a bad one", async () => {
    const { id } = await createTeacher(fx.db, miamiManager, miami, base({ phone: "٠١٠١٢٣٤٥٦٧٨" }));
    const [row] = await fx.db.select().from(teachers).where(eq(teachers.id, id));
    expect(row.phone).toBe("01012345678");
    const err = (await failure(createTeacher(fx.db, miamiManager, miami, base({ phone: "123" })))) as ValidationError;
    expect(err.fieldErrors?.phone?.code).toBe("invalidPhone");
  });

  it("stores an empty phone, blank English name and blank bio as null", async () => {
    const { id } = await createTeacher(fx.db, miamiManager, miami, base({ phone: "  ", nameEn: " ", bio: "", bioEn: "" }));
    const [row] = await fx.db.select().from(teachers).where(eq(teachers.id, id));
    expect(row).toMatchObject({ phone: null, nameEn: null, bio: null, bioEn: null });
  });

  it("rejects a 141-character bio with the max param", async () => {
    for (const field of ["bio", "bioEn"]) {
      const err = (await failure(
        createTeacher(fx.db, miamiManager, miami, base({ [field]: "ب".repeat(141) })),
      )) as ValidationError;
      expect(err.fieldErrors?.[field]).toEqual({ code: "tooLong", params: { max: 140 } });
    }
    await expect(createTeacher(fx.db, miamiManager, miami, base({ bio: "x".repeat(140) }))).resolves.toHaveProperty("id");
  });

  it("rejects a subject of another branch", async () => {
    const err = (await failure(
      createTeacher(fx.db, miamiManager, miami, base({ subjectIds: [seoufSubject] })),
    )) as ValidationError;
    expect(err.fieldErrors?.subjectIds?.code).toBe("notInBranch");
    const bad = (await failure(
      createTeacher(fx.db, miamiManager, miami, base({ subjectIds: ["nope"] })),
    )) as ValidationError;
    expect(bad.fieldErrors?.subjectIds?.code).toBe("notInBranch");
  });

  it("defaults showOnWebsite to false", async () => {
    const { id } = await createTeacher(fx.db, miamiManager, miami, base());
    const [row] = await fx.db.select().from(teachers).where(eq(teachers.id, id));
    expect(row.showOnWebsite).toBe(false);
    expect(row.active).toBe(true);
    const { id: on } = await createTeacher(fx.db, miamiManager, miami, base({ showOnWebsite: true }));
    const [row2] = await fx.db.select().from(teachers).where(eq(teachers.id, on));
    expect(row2.showOnWebsite).toBe(true);
  });

  it("rejects a duplicate name in a branch but allows it in another", async () => {
    await createTeacher(fx.db, miamiManager, miami, base({ name: "dup" }));
    const err = (await failure(createTeacher(fx.db, miamiManager, miami, base({ name: "dup" })))) as ValidationError;
    expect(err.fieldErrors?.name?.code).toBe("duplicateName");
    await expect(createTeacher(fx.db, owner, seouf, base({ name: "dup" }))).resolves.toHaveProperty("id");
  });

  it("refuses staff with nothing, and needs a single branch to create", async () => {
    await expect(createTeacher(fx.db, plainStaff, miami, base())).rejects.toBeInstanceOf(ForbiddenError);
    await expect(listTeachers(fx.db, plainStaff, miami)).rejects.toBeInstanceOf(ForbiddenError);
    const all = await testScope(fx, "all");
    await failure(createTeacher(fx.db, owner, all, base()));
  });

  it("a viewer (teachers.view) lists but cannot create, update, deactivate or remove", async () => {
    const { id } = await createTeacher(fx.db, miamiManager, miami, base());
    expect((await listTeachers(fx.db, viewer, miami)).some((t) => t.id === id)).toBe(true);
    await expect(createTeacher(fx.db, viewer, miami, base())).rejects.toBeInstanceOf(ForbiddenError);
    await expect(updateTeacher(fx.db, viewer, miami, id, base())).rejects.toBeInstanceOf(ForbiddenError);
    await expect(setTeacherActive(fx.db, viewer, miami, id, false)).rejects.toBeInstanceOf(ForbiddenError);
    await expect(deleteTeacher(fx.db, viewer, miami, id)).rejects.toBeInstanceOf(ForbiddenError);
  });

  it("an adder creates only", async () => {
    const { id } = await createTeacher(fx.db, adder, miami, base());
    await expect(updateTeacher(fx.db, adder, miami, id, base())).rejects.toBeInstanceOf(ForbiddenError);
    await expect(setTeacherActive(fx.db, adder, miami, id, false)).rejects.toBeInstanceOf(ForbiddenError);
    await expect(deleteTeacher(fx.db, adder, miami, id)).rejects.toBeInstanceOf(ForbiddenError);
  });

  it("an editor updates and deactivates only", async () => {
    const { id } = await createTeacher(fx.db, miamiManager, miami, base());
    await updateTeacher(fx.db, editor, miami, id, base({ name: "edited-by-editor" }));
    await setTeacherActive(fx.db, editor, miami, id, false);
    const [row] = await fx.db.select().from(teachers).where(eq(teachers.id, id));
    expect(row).toMatchObject({ name: "edited-by-editor", active: false });
    await expect(createTeacher(fx.db, editor, miami, base())).rejects.toBeInstanceOf(ForbiddenError);
    await expect(deleteTeacher(fx.db, editor, miami, id)).rejects.toBeInstanceOf(ForbiddenError);
  });

  it("a deleter removes only", async () => {
    const { id } = await createTeacher(fx.db, miamiManager, miami, base());
    await expect(createTeacher(fx.db, deleter, miami, base())).rejects.toBeInstanceOf(ForbiddenError);
    await expect(updateTeacher(fx.db, deleter, miami, id, base())).rejects.toBeInstanceOf(ForbiddenError);
    await expect(setTeacherActive(fx.db, deleter, miami, id, false)).rejects.toBeInstanceOf(ForbiddenError);
    await deleteTeacher(fx.db, deleter, miami, id);
    expect(await fx.db.select().from(teachers).where(eq(teachers.id, id))).toHaveLength(0);
  });

  it("replaces the subjects on update", async () => {
    const { id } = await createTeacher(fx.db, miamiManager, miami, base({ subjectIds: [miamiSubjectA] }));
    expect(await subjectIdsOf(id)).toEqual([miamiSubjectA]);
    await updateTeacher(fx.db, miamiManager, miami, id, { name: "renamed", subjectIds: [miamiSubjectB] });
    expect(await subjectIdsOf(id)).toEqual([miamiSubjectB]);
    const err = (await failure(
      updateTeacher(fx.db, miamiManager, miami, id, { name: "renamed", subjectIds: [seoufSubject] }),
    )) as ValidationError;
    expect(err.fieldErrors?.subjectIds?.code).toBe("notInBranch");
    expect(await subjectIdsOf(id)).toEqual([miamiSubjectB]);
  });

  it("lets the owner in all scope update a Seouf teacher using Seouf subjects", async () => {
    const { id } = await createTeacher(fx.db, owner, seouf, base());
    const all = await testScope(fx, "all");
    await updateTeacher(fx.db, owner, all, id, { name: "seouf-t", subjectIds: [seoufSubject] });
    expect(await subjectIdsOf(id)).toEqual([seoufSubject]);
    const [row] = await fx.db.select().from(teachers).where(eq(teachers.id, id));
    expect(row.centerId).toBe(fx.seoufId);
    await failure(updateTeacher(fx.db, owner, all, id, { name: "seouf-t", subjectIds: [miamiSubjectA] }));
  });

  it("hides a Seouf teacher from a Miami manager", async () => {
    const { id } = await createTeacher(fx.db, owner, seouf, base());
    await expect(updateTeacher(fx.db, miamiManager, miami, id, base())).rejects.toBeInstanceOf(NotFoundError);
    await expect(setTeacherActive(fx.db, miamiManager, miami, id, false)).rejects.toBeInstanceOf(NotFoundError);
    await expect(deleteTeacher(fx.db, miamiManager, miami, id)).rejects.toBeInstanceOf(NotFoundError);
    await expect(deleteTeacher(fx.db, miamiManager, miami, "not-a-uuid")).rejects.toBeInstanceOf(NotFoundError);
  });

  it("deactivates and reactivates, and logs it", async () => {
    const { id } = await createTeacher(fx.db, miamiManager, miami, base());
    await setTeacherActive(fx.db, miamiManager, miami, id, false);
    expect((await fx.db.select().from(teachers).where(eq(teachers.id, id)))[0].active).toBe(false);
    await setTeacherActive(fx.db, miamiManager, miami, id, true);
    expect((await fx.db.select().from(teachers).where(eq(teachers.id, id)))[0].active).toBe(true);
    const log = await fx.db.select().from(activityLog).where(eq(activityLog.entityId, id));
    expect(log.map((l) => l.action).sort()).toEqual(["teacher.activate", "teacher.create", "teacher.deactivate"]);
  });

  it("lists teachers with subjects and photo flag", async () => {
    const { id } = await createTeacher(
      fx.db,
      miamiManager,
      miami,
      base({ name: "listed", subjectIds: [miamiSubjectA, miamiSubjectB] }),
    );
    const row = (await listTeachers(fx.db, miamiManager, miami)).find((t) => t.id === id);
    expect(row).toMatchObject({ name: "listed", hasPhoto: false, active: true, showOnWebsite: false, centerId: fx.miamiId });
    expect(row?.subjects.map((s) => s.name)).toEqual(["math", "physics"]);
    expect((await listTeachers(fx.db, miamiManager, miami)).some((t) => t.centerId === fx.seoufId)).toBe(false);
  });

  it("does not delete a teacher used by a group, and deletes a free one", async () => {
    const { id: used } = await createTeacher(fx.db, miamiManager, miami, base({ subjectIds: [miamiSubjectA] }));
    const [level] = await fx.db.insert(levels).values({ centerId: fx.miamiId, name: `l-${Math.random()}` }).returning();
    const [room] = await fx.db.insert(rooms).values({ centerId: fx.miamiId, name: `r-${Math.random()}`, capacity: 10 }).returning();
    await fx.db.insert(groups).values({
      centerId: fx.miamiId, levelId: level.id, subjectId: miamiSubjectA, teacherId: used, roomId: room.id,
      weekdays: [6], startTime: "10:00", endTime: "11:00", monthlyFee: 1000,
    });
    const err = (await failure(deleteTeacher(fx.db, miamiManager, miami, used))) as ValidationError;
    expect(err.payload.code).toBe("teacherInUse");

    const { id: free } = await createTeacher(fx.db, miamiManager, miami, base({ subjectIds: [miamiSubjectA] }));
    await deleteTeacher(fx.db, miamiManager, miami, free);
    expect(await fx.db.select().from(teachers).where(eq(teachers.id, free))).toHaveLength(0);
    expect(await subjectIdsOf(free)).toEqual([]);
    const log = await fx.db.select().from(activityLog).where(eq(activityLog.entityId, free));
    expect(log.map((l) => l.action)).toContain("teacher.delete");
  });
});
