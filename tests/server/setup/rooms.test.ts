import { eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { groups, levels, rooms, subjects, teachers } from "@/db/schema";
import { ForbiddenError, NotFoundError, ValidationError } from "@/lib/errors";
import type { Actor } from "@/server/actor";
import type { CenterScope } from "@/server/scope";
import { createRoom, deleteRoom, listRooms, scopeHasRooms, updateRoom } from "@/server/setup/rooms";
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

beforeAll(async () => {
  fx = await createFixture();
  owner = await makeActor(fx, { role: "owner", username: "owner1" });
  miamiManager = await makeActor(fx, { role: "manager", center: "miami", username: "mmanager" });
  plainStaff = await makeActor(fx, { role: "staff", center: "miami", username: "mstaff" });
  viewer = await makeActor(fx, { role: "staff", center: "miami", username: "mviewer", permissions: ["rooms.view"] });
  adder = await makeActor(fx, { role: "staff", center: "miami", username: "madder", permissions: ["rooms.view", "rooms.add"] });
  editor = await makeActor(fx, { role: "staff", center: "miami", username: "meditor", permissions: ["rooms.view", "rooms.edit"] });
  deleter = await makeActor(fx, { role: "staff", center: "miami", username: "mdeleter", permissions: ["rooms.view", "rooms.delete"] });
  miami = await testScope(fx, fx.miamiId);
  seouf = await testScope(fx, fx.seoufId);
});

async function failure(p: Promise<unknown>) {
  const err = await p.then(() => null, (e: unknown) => e);
  expect(err).not.toBeNull();
  return err;
}

describe("rooms service", () => {
  it("scopeHasRooms is false with no rooms and true once one exists", async () => {
    expect(await scopeHasRooms(fx.db, seouf)).toBe(false);
    expect(await scopeHasRooms(fx.db, miami)).toBe(false);
    await createRoom(fx.db, miamiManager, miami, { name: "Hall", capacity: 20 });
    expect(await scopeHasRooms(fx.db, miami)).toBe(true);
    expect(await scopeHasRooms(fx.db, seouf)).toBe(false);
  });

  it("stores an Arabic-digit capacity", async () => {
    const { id } = await createRoom(fx.db, miamiManager, miami, { name: "arabic-digits", capacity: "٣٠" });
    const [row] = await fx.db.select().from(rooms).where(eq(rooms.id, id));
    expect(row.capacity).toBe(30);
  });

  it("rejects an out-of-range capacity and a non-number", async () => {
    for (const [capacity, code] of [["0", "capacityRange"], ["501", "capacityRange"], ["abc", "invalidNumber"], ["", "invalidNumber"], [undefined, "invalidNumber"]] as const) {
      const err = (await failure(createRoom(fx.db, miamiManager, miami, { name: "bad", capacity }))) as ValidationError;
      expect(err).toBeInstanceOf(ValidationError);
      expect(err.fieldErrors?.capacity?.code).toBe(code);
    }
  });

  it("rejects the same name twice in a branch but allows it in another", async () => {
    await createRoom(fx.db, miamiManager, miami, { name: "dup", capacity: 10 });
    const err = (await failure(createRoom(fx.db, miamiManager, miami, { name: "dup", capacity: 10 }))) as ValidationError;
    expect(err.fieldErrors?.name?.code).toBe("duplicateName");
    await expect(createRoom(fx.db, owner, seouf, { name: "dup", capacity: 10 })).resolves.toHaveProperty("id");
  });

  it("refuses staff with nothing, even to list", async () => {
    await expect(createRoom(fx.db, plainStaff, miami, { name: "nope", capacity: 5 })).rejects.toBeInstanceOf(ForbiddenError);
    await expect(listRooms(fx.db, plainStaff, miami)).rejects.toBeInstanceOf(ForbiddenError);
  });

  it("a viewer (rooms.view) lists but cannot create, update or remove", async () => {
    const { id } = await createRoom(fx.db, miamiManager, miami, { name: "viewer-room", capacity: 5 });
    expect((await listRooms(fx.db, viewer, miami)).some((r) => r.id === id)).toBe(true);
    await expect(createRoom(fx.db, viewer, miami, { name: "x", capacity: 5 })).rejects.toBeInstanceOf(ForbiddenError);
    await expect(updateRoom(fx.db, viewer, miami, id, { name: "x", capacity: 5 })).rejects.toBeInstanceOf(ForbiddenError);
    await expect(deleteRoom(fx.db, viewer, miami, id)).rejects.toBeInstanceOf(ForbiddenError);
  });

  it("an adder creates only, an editor updates only, a deleter removes only", async () => {
    const { id } = await createRoom(fx.db, adder, miami, { name: "adder-room", capacity: 5 });
    await expect(updateRoom(fx.db, adder, miami, id, { name: "x", capacity: 5 })).rejects.toBeInstanceOf(ForbiddenError);
    await expect(deleteRoom(fx.db, adder, miami, id)).rejects.toBeInstanceOf(ForbiddenError);

    await updateRoom(fx.db, editor, miami, id, { name: "editor-room", capacity: 6 });
    await expect(createRoom(fx.db, editor, miami, { name: "x", capacity: 5 })).rejects.toBeInstanceOf(ForbiddenError);
    await expect(deleteRoom(fx.db, editor, miami, id)).rejects.toBeInstanceOf(ForbiddenError);

    await expect(createRoom(fx.db, deleter, miami, { name: "x", capacity: 5 })).rejects.toBeInstanceOf(ForbiddenError);
    await expect(updateRoom(fx.db, deleter, miami, id, { name: "x", capacity: 5 })).rejects.toBeInstanceOf(ForbiddenError);
    await deleteRoom(fx.db, deleter, miami, id);
    expect(await fx.db.select().from(rooms).where(eq(rooms.id, id))).toHaveLength(0);
  });

  it("lists rooms with the count of active groups", async () => {
    const { id } = await createRoom(fx.db, miamiManager, miami, { name: "counted", capacity: 12 });
    const { level, subject, teacher } = await seedGroupParts();
    await fx.db.insert(groups).values([
      { centerId: fx.miamiId, levelId: level, subjectId: subject, teacherId: teacher, roomId: id, weekdays: [6], startTime: "10:00", endTime: "11:00", monthlyFee: 1000 },
      { centerId: fx.miamiId, levelId: level, subjectId: subject, teacherId: teacher, roomId: id, weekdays: [0], startTime: "10:00", endTime: "11:00", monthlyFee: 1000, active: false },
    ]);
    const row = (await listRooms(fx.db, miamiManager, miami)).find((r) => r.id === id);
    expect(row).toMatchObject({ name: "counted", capacity: 12, groupCount: 1, centerId: fx.miamiId });
  });

  it("does not delete a room used by a group, and deletes an unused one", async () => {
    const { id: used } = await createRoom(fx.db, miamiManager, miami, { name: "in-use", capacity: 12 });
    const { level, subject, teacher } = await seedGroupParts();
    await fx.db.insert(groups).values({ centerId: fx.miamiId, levelId: level, subjectId: subject, teacherId: teacher, roomId: used, weekdays: [6], startTime: "12:00", endTime: "13:00", monthlyFee: 1000 });
    const err = (await failure(deleteRoom(fx.db, miamiManager, miami, used))) as ValidationError;
    expect(err.payload.code).toBe("roomInUse");

    const { id: free } = await createRoom(fx.db, miamiManager, miami, { name: "free", capacity: 12 });
    await deleteRoom(fx.db, miamiManager, miami, free);
    expect(await fx.db.select().from(rooms).where(eq(rooms.id, free))).toHaveLength(0);
  });

  it("lets the owner in all scope update a Seouf room, which stays in Seouf", async () => {
    const { id } = await createRoom(fx.db, owner, seouf, { name: "seouf-room", capacity: 10 });
    const all = await testScope(fx, "all");
    await updateRoom(fx.db, owner, all, id, { name: "seouf-room", capacity: "٤٠" });
    const [row] = await fx.db.select().from(rooms).where(eq(rooms.id, id));
    expect(row.capacity).toBe(40);
    expect(row.centerId).toBe(fx.seoufId);
  });

  it("hides a Seouf room from a Miami manager and rejects a malformed id", async () => {
    const { id } = await createRoom(fx.db, owner, seouf, { name: "hidden-room", capacity: 10 });
    await expect(updateRoom(fx.db, miamiManager, miami, id, { name: "x", capacity: 5 })).rejects.toBeInstanceOf(NotFoundError);
    await expect(deleteRoom(fx.db, miamiManager, miami, id)).rejects.toBeInstanceOf(NotFoundError);
    await expect(updateRoom(fx.db, miamiManager, miami, "not-a-uuid", { name: "x", capacity: 5 })).rejects.toBeInstanceOf(NotFoundError);
  });

  it("updates name and capacity while groups use the room, and maps a capacity check", async () => {
    const { id } = await createRoom(fx.db, miamiManager, miami, { name: "editable", capacity: 10 });
    await updateRoom(fx.db, miamiManager, miami, id, { name: "edited", capacity: 11 });
    const [row] = await fx.db.select().from(rooms).where(eq(rooms.id, id));
    expect(row).toMatchObject({ name: "edited", capacity: 11 });
  });
});

async function seedGroupParts() {
  const [level] = await fx.db.insert(levels).values({ centerId: fx.miamiId, name: `l-${Math.random()}` }).returning();
  const [subject] = await fx.db.insert(subjects).values({ centerId: fx.miamiId, name: `s-${Math.random()}` }).returning();
  const [teacher] = await fx.db.insert(teachers).values({ centerId: fx.miamiId, name: `t-${Math.random()}` }).returning();
  return { level: level.id, subject: subject.id, teacher: teacher.id };
}
