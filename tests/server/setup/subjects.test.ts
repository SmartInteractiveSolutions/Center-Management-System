import { describe, expect, it } from "vitest";
import { groups, levels, rooms, subjects, teacherSubjects, teachers } from "@/db/schema";
import { ForbiddenError, ValidationError } from "@/lib/errors";
import { createSubject, deleteSubject, listSubjects, updateSubject } from "@/server/setup/subjects";
import { makeActor } from "../../helpers/fixtures";
import { namedItemsSuite } from "../../helpers/named-items-suite";

const ctx = namedItemsSuite({
  kind: "subject",
  area: "levels",
  table: subjects,
  list: listSubjects,
  create: createSubject,
  update: updateSubject,
  remove: deleteSubject,
});

describe("subjects service: subject-only cases", () => {
  it("staff with only teachers.view list subjects (for the teacher form) but cannot create one", async () => {
    const miami = await ctx.miami();
    await createSubject(ctx.fx.db, ctx.miamiManager, miami, { name: "for-teacher-form" });
    const teacherViewer = await makeActor(ctx.fx, {
      role: "staff",
      center: "miami",
      username: "mteacherviewer",
      permissions: ["teachers.view"],
    });
    const names = (await listSubjects(ctx.fx.db, teacherViewer, miami)).map((r) => r.name);
    expect(names).toContain("for-teacher-form");
    await expect(createSubject(ctx.fx.db, teacherViewer, miami, { name: "nope" })).rejects.toBeInstanceOf(ForbiddenError);
  });

  it("lists by name within a branch", async () => {
    const miami = await ctx.miami();
    await createSubject(ctx.fx.db, ctx.miamiManager, miami, { name: "list-b" });
    await createSubject(ctx.fx.db, ctx.miamiManager, miami, { name: "list-a" });
    const names = (await listSubjects(ctx.fx.db, ctx.miamiManager, miami)).filter((s) => s.name.startsWith("list-")).map((s) => s.name);
    expect(names).toEqual(["list-a", "list-b"]);
  });

  it("refuses to delete a subject used by a group", async () => {
    const { fx } = ctx;
    const miami = await ctx.miami();
    const { id: used } = await createSubject(fx.db, ctx.miamiManager, miami, { name: "used-subject" });
    const [level] = await fx.db.insert(levels).values({ centerId: fx.miamiId, name: "l-for-subject" }).returning();
    const [room] = await fx.db.insert(rooms).values({ centerId: fx.miamiId, name: "r-for-subject", capacity: 10 }).returning();
    const [teacher] = await fx.db.insert(teachers).values({ centerId: fx.miamiId, name: "t-for-subject" }).returning();
    await fx.db.insert(groups).values({
      centerId: fx.miamiId, levelId: level.id, subjectId: used, teacherId: teacher.id, roomId: room.id,
      weekdays: [6], startTime: "10:00", endTime: "11:00", monthlyFee: 10000,
    });
    const err = await deleteSubject(fx.db, ctx.miamiManager, miami, used).then(() => null, (e: unknown) => e);
    expect(err).toBeInstanceOf(ValidationError);
    expect((err as ValidationError).payload.code).toBe("subjectInUse");
  });

  it("refuses to delete a subject a teacher teaches", async () => {
    const { fx } = ctx;
    const miami = await ctx.miami();
    const { id } = await createSubject(fx.db, ctx.miamiManager, miami, { name: "taught-subject" });
    const [teacher] = await fx.db.insert(teachers).values({ centerId: fx.miamiId, name: "t-teaches" }).returning();
    await fx.db.insert(teacherSubjects).values({ centerId: fx.miamiId, teacherId: teacher.id, subjectId: id });
    const err = await deleteSubject(fx.db, ctx.miamiManager, miami, id).then(() => null, (e: unknown) => e);
    expect((err as ValidationError).payload.code).toBe("subjectInUse");
  });
});
