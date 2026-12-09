import { eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { activityLog, teacherPhotos, teachers } from "@/db/schema";
import { ForbiddenError, NotFoundError, ValidationError } from "@/lib/errors";
import type { Actor } from "@/server/actor";
import type { CenterScope } from "@/server/scope";
import { loadTeacherPhoto, removeTeacherPhoto, setTeacherPhoto } from "@/server/setup/teacher-photos";
import { createTeacher, deleteTeacher } from "@/server/setup/teachers";
import { createFixture, makeActor, type Fixture } from "../../helpers/fixtures";
import { testScope } from "../../helpers/scope";

let fx: Fixture;
let owner: Actor;
let miamiManager: Actor;
let plainStaff: Actor;
let viewer: Actor;
let editor: Actor;
let adder: Actor;
let miami: CenterScope;
let seouf: CenterScope;

beforeAll(async () => {
  fx = await createFixture();
  owner = await makeActor(fx, { role: "owner", username: "owner1" });
  miamiManager = await makeActor(fx, { role: "manager", center: "miami", username: "mmanager" });
  plainStaff = await makeActor(fx, { role: "staff", center: "miami", username: "mstaff" });
  viewer = await makeActor(fx, { role: "staff", center: "miami", username: "mviewer", permissions: ["teachers.view"] });
  editor = await makeActor(fx, { role: "staff", center: "miami", username: "meditor", permissions: ["teachers.view", "teachers.edit"] });
  adder = await makeActor(fx, { role: "staff", center: "miami", username: "madder", permissions: ["teachers.view", "teachers.add"] });
  miami = await testScope(fx, fx.miamiId);
  seouf = await testScope(fx, fx.seoufId);
});

const png = (extra = 8) =>
  Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, ...new Array(extra).fill(7)]);
const gif = () => Uint8Array.from([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 1, 2, 3]);
const file = (bytes: Uint8Array) => ({ bytes, size: bytes.byteLength });
const newTeacher = async (scope = miami, actor: Actor = miamiManager) =>
  (await createTeacher(fx.db, actor, scope, { name: `t-${Math.random()}`, subjectIds: [] })).id;

async function failure(p: Promise<unknown>) {
  const err = await p.then(() => null, (e: unknown) => e);
  expect(err).not.toBeNull();
  return err;
}

describe("teacher photos", () => {
  it("stores the sniffed type even when the caller claims another", async () => {
    const id = await newTeacher();
    // The service has no declared-type input at all; a JPEG claim cannot reach it.
    await setTeacherPhoto(fx.db, miamiManager, miami, id, { ...file(png()), type: "image/jpeg" } as never);
    const [row] = await fx.db.select().from(teacherPhotos).where(eq(teacherPhotos.teacherId, id));
    expect(row.contentType).toBe("image/png");
    const loaded = await loadTeacherPhoto(fx.db, miamiManager, miami, id);
    expect(loaded.contentType).toBe("image/png");
    expect(Array.from(loaded.bytes)).toEqual(Array.from(png()));
  });

  it("upserts a second photo", async () => {
    const id = await newTeacher();
    await setTeacherPhoto(fx.db, miamiManager, miami, id, file(png(8)));
    await setTeacherPhoto(fx.db, miamiManager, miami, id, file(png(20)));
    const rows = await fx.db.select().from(teacherPhotos).where(eq(teacherPhotos.teacherId, id));
    expect(rows).toHaveLength(1);
    expect(rows[0].bytes.byteLength).toBe(28);
  });

  it("rejects a GIF with photoType", async () => {
    const id = await newTeacher();
    const err = (await failure(setTeacherPhoto(fx.db, miamiManager, miami, id, file(gif())))) as ValidationError;
    expect(err.payload.code).toBe("photoType");
    expect(await fx.db.select().from(teacherPhotos).where(eq(teacherPhotos.teacherId, id))).toHaveLength(0);
  });

  it("rejects an oversize file with photoSize, and accepts exactly 2 MB", async () => {
    const id = await newTeacher();
    const big = png(2_097_153 - 8);
    expect(big.byteLength).toBe(2_097_153);
    const err = (await failure(setTeacherPhoto(fx.db, miamiManager, miami, id, file(big)))) as ValidationError;
    expect(err.payload.code).toBe("photoSize");
    // The declared size is not trusted either way.
    const lie = (await failure(
      setTeacherPhoto(fx.db, miamiManager, miami, id, { bytes: big, size: 10 }),
    )) as ValidationError;
    expect(lie.payload.code).toBe("photoSize");
    await expect(setTeacherPhoto(fx.db, miamiManager, miami, id, file(png(2_097_152 - 8)))).resolves.toBeUndefined();
  });

  it("hides a Seouf teacher's photo from a Miami manager", async () => {
    const id = await newTeacher(seouf, owner);
    await setTeacherPhoto(fx.db, owner, seouf, id, file(png()));
    await expect(loadTeacherPhoto(fx.db, miamiManager, miami, id)).rejects.toBeInstanceOf(NotFoundError);
    await expect(setTeacherPhoto(fx.db, miamiManager, miami, id, file(png()))).rejects.toBeInstanceOf(NotFoundError);
    await expect(removeTeacherPhoto(fx.db, miamiManager, miami, id)).rejects.toBeInstanceOf(NotFoundError);
    await expect(loadTeacherPhoto(fx.db, miamiManager, miami, "not-a-uuid")).rejects.toBeInstanceOf(NotFoundError);
    const all = await testScope(fx, "all");
    await expect(loadTeacherPhoto(fx.db, owner, all, id)).resolves.toHaveProperty("contentType", "image/png");
  });

  it("refuses staff with nothing", async () => {
    const id = await newTeacher();
    await expect(setTeacherPhoto(fx.db, plainStaff, miami, id, file(png()))).rejects.toBeInstanceOf(ForbiddenError);
    await expect(loadTeacherPhoto(fx.db, plainStaff, miami, id)).rejects.toBeInstanceOf(ForbiddenError);
    await expect(removeTeacherPhoto(fx.db, plainStaff, miami, id)).rejects.toBeInstanceOf(ForbiddenError);
  });

  it("loading needs teachers.view; setting and removing need teachers.edit", async () => {
    const id = await newTeacher();
    await setTeacherPhoto(fx.db, miamiManager, miami, id, file(png()));
    await expect(loadTeacherPhoto(fx.db, viewer, miami, id)).resolves.toHaveProperty("contentType", "image/png");
    await expect(setTeacherPhoto(fx.db, viewer, miami, id, file(png(12)))).rejects.toBeInstanceOf(ForbiddenError);
    await expect(removeTeacherPhoto(fx.db, viewer, miami, id)).rejects.toBeInstanceOf(ForbiddenError);

    await setTeacherPhoto(fx.db, editor, miami, id, file(png(12)));
    expect((await loadTeacherPhoto(fx.db, editor, miami, id)).bytes.byteLength).toBe(20);
    await removeTeacherPhoto(fx.db, editor, miami, id);
    await expect(loadTeacherPhoto(fx.db, editor, miami, id)).rejects.toBeInstanceOf(NotFoundError);
  });

  it("lets add-only staff create a teacher with a photo, stored with the sniffed type and logged", async () => {
    const { id } = await createTeacher(fx.db, adder, miami, { name: "with-photo", subjectIds: [] }, file(png()));
    const [row] = await fx.db.select().from(teacherPhotos).where(eq(teacherPhotos.teacherId, id));
    expect(row).toMatchObject({ contentType: "image/png", centerId: fx.miamiId });
    expect(Array.from(row.bytes)).toEqual(Array.from(png()));
    const log = await fx.db.select().from(activityLog).where(eq(activityLog.entityId, id));
    expect(log.map((l) => l.action).sort()).toEqual(["teacher.create", "teacher.photo"]);
  });

  it("refuses add-only staff a photo change on an existing teacher", async () => {
    const id = await newTeacher();
    await expect(setTeacherPhoto(fx.db, adder, miami, id, file(png()))).rejects.toBeInstanceOf(ForbiddenError);
    await expect(removeTeacherPhoto(fx.db, adder, miami, id)).rejects.toBeInstanceOf(ForbiddenError);
    expect(await fx.db.select().from(teacherPhotos).where(eq(teacherPhotos.teacherId, id))).toHaveLength(0);
  });

  it("writes nothing when the photo given on create fails", async () => {
    for (const [name, photo, code] of [
      ["bad-type", file(gif()), "photoType"],
      ["bad-size", { bytes: png(2_097_153 - 8), size: 10 }, "photoSize"],
    ] as const) {
      const err = (await failure(createTeacher(fx.db, adder, miami, { name, subjectIds: [] }, photo))) as ValidationError;
      expect(err.payload.code).toBe(code);
      expect(await fx.db.select().from(teachers).where(eq(teachers.name, name))).toHaveLength(0);
    }
  });

  it("writes no photo when the teacher row itself fails", async () => {
    await createTeacher(fx.db, adder, miami, { name: "taken-name", subjectIds: [] });
    const before = (await fx.db.select().from(teacherPhotos)).length;
    const err = (await failure(
      createTeacher(fx.db, adder, miami, { name: "taken-name", subjectIds: [] }, file(png())),
    )) as ValidationError;
    expect(err.fieldErrors?.name?.code).toBe("duplicateName");
    expect(await fx.db.select().from(teacherPhotos)).toHaveLength(before);
  });

  it("is not found after removal, and when there never was a photo", async () => {
    const id = await newTeacher();
    await expect(loadTeacherPhoto(fx.db, miamiManager, miami, id)).rejects.toBeInstanceOf(NotFoundError);
    await setTeacherPhoto(fx.db, miamiManager, miami, id, file(png()));
    await removeTeacherPhoto(fx.db, miamiManager, miami, id);
    await expect(loadTeacherPhoto(fx.db, miamiManager, miami, id)).rejects.toBeInstanceOf(NotFoundError);
  });

  it("is removed with the teacher", async () => {
    const id = await newTeacher();
    await setTeacherPhoto(fx.db, miamiManager, miami, id, file(png()));
    await deleteTeacher(fx.db, miamiManager, miami, id);
    expect(await fx.db.select().from(teacherPhotos).where(eq(teacherPhotos.teacherId, id))).toHaveLength(0);
    expect(await fx.db.select().from(teachers).where(eq(teachers.id, id))).toHaveLength(0);
  });
});
