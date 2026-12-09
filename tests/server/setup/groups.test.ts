import { and, eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { activityLog, groups, levels, rooms, subjects, teachers } from "@/db/schema";
import { ForbiddenError, NotFoundError, ValidationError } from "@/lib/errors";
import type { Actor } from "@/server/actor";
import type { CenterScope } from "@/server/scope";
import {
  addGroupPause,
  createGroup,
  deleteGroupPause,
  getGroup,
  groupFormOptions,
  listGroups,
  setGroupActive,
  updateGroup,
} from "@/server/setup/groups";
import { createFixture, makeActor, type Fixture } from "../../helpers/fixtures";
import { testScope } from "../../helpers/scope";

let fx: Fixture;
let owner: Actor;
let miamiManager: Actor;
let viewer: Actor;
let editor: Actor;
let adder: Actor;
let miami: CenterScope;
let seouf: CenterScope;
let all: CenterScope;

type Ids = { level: string; subject: string; subjectEn: string; teacher: string; r1: string; r2: string };
let m: Ids;
let s: { level: string; subject: string; teacher: string; room: string };

async function seedCenter(centerId: string, tag: string) {
  const [level] = await fx.db.insert(levels).values({ centerId, name: `مستوى ${tag}` }).returning();
  const [subject] = await fx.db.insert(subjects).values({ centerId, name: `مادة ${tag}` }).returning();
  const [subjectEn] = await fx.db.insert(subjects).values({ centerId, name: `علوم ${tag}`, nameEn: `Science ${tag}` }).returning();
  const [teacher] = await fx.db.insert(teachers).values({ centerId, name: `رياض ${tag}` }).returning();
  const [r1] = await fx.db.insert(rooms).values({ centerId, name: "R1", capacity: 20 }).returning();
  const [r2] = await fx.db.insert(rooms).values({ centerId, name: "R2", capacity: 30 }).returning();
  return { level: level.id, subject: subject.id, subjectEn: subjectEn.id, teacher: teacher.id, r1: r1.id, r2: r2.id };
}

beforeAll(async () => {
  fx = await createFixture();
  owner = await makeActor(fx, { role: "owner", username: "owner1" });
  miamiManager = await makeActor(fx, { role: "manager", center: "miami", username: "mmanager" });
  viewer = await makeActor(fx, { role: "staff", center: "miami", username: "mviewer", permissions: ["groups.view"] });
  editor = await makeActor(fx, { role: "staff", center: "miami", username: "meditor", permissions: ["groups.view", "groups.edit"] });
  adder = await makeActor(fx, { role: "staff", center: "miami", username: "madder", permissions: ["groups.view", "groups.add"] });
  miami = await testScope(fx, fx.miamiId);
  seouf = await testScope(fx, fx.seoufId);
  all = await testScope(fx, "all");
  m = await seedCenter(fx.miamiId, "m");
  const x = await seedCenter(fx.seoufId, "s");
  s = { level: x.level, subject: x.subject, teacher: x.teacher, room: x.r1 };
});

const base = (over: Record<string, unknown> = {}) => ({
  levelId: m.level,
  subjectId: m.subject,
  teacherId: m.teacher,
  roomId: m.r1,
  weekdays: [6],
  startTime: "16:00",
  endTime: "17:30",
  monthlyFee: "60",
  ...over,
});

async function failure(p: Promise<unknown>) {
  const err = await p.then(() => null, (e: unknown) => e);
  expect(err).not.toBeNull();
  return err;
}

describe("groups service", () => {
  let a: string;
  let b: string;

  it("books rooms without double-booking", async () => {
    a = (await createGroup(fx.db, miamiManager, miami, base())).id;
    b = (await createGroup(fx.db, miamiManager, miami, base({ startTime: "17:30", endTime: "19:00" }))).id;

    const err = (await failure(
      createGroup(fx.db, miamiManager, miami, base({ weekdays: [6, 1], startTime: "17:00", endTime: "18:00" })),
    )) as ValidationError;
    expect(err).toBeInstanceOf(ValidationError);
    expect(err.fieldErrors?.roomId).toEqual({
      code: "roomBusy",
      params: {
        room: "R1",
        day: { weekday: 6 },
        from: { time: "16:00" },
        to: { time: "17:30" },
        group: { names: [{ name: "مادة m", nameEn: null }, { name: "مستوى m", nameEn: null }] },
      },
    });
    // The top-level payload (what the toast reads) carries the same params.
    expect(err.payload).toEqual({ code: "roomBusy", params: err.fieldErrors?.roomId?.params });

    await expect(createGroup(fx.db, miamiManager, miami, base({ roomId: m.r2 }))).resolves.toHaveProperty("id");
  });

  it("sends the clashing group's names structured, for the page to localize", async () => {
    const sci = await createGroup(fx.db, miamiManager, miami, base({ roomId: m.r2, subjectId: m.subjectEn, weekdays: [0], startTime: "10:00", endTime: "11:00" }));
    expect(sci.id).toBeTruthy();
    for (const locale of ["ar", "en"] as const) {
      const err = (await failure(
        createGroup(fx.db, { ...miamiManager, locale }, miami, base({ roomId: m.r2, subjectId: m.subject, weekdays: [0], startTime: "10:30", endTime: "11:30" })),
      )) as ValidationError;
      // Independent of the actor's saved locale, and never a pre-rendered string.
      expect(err.payload.params?.group).toEqual({
        names: [{ name: "علوم m", nameEn: "Science m" }, { name: "مستوى m", nameEn: null }],
      });
      expect(err.payload.params?.day).toEqual({ weekday: 0 });
      expect(typeof err.payload.params?.group).toBe("object");
    }
  });

  it("blocks an edit into a busy slot but allows an edit within its own slot", async () => {
    const err = (await failure(updateGroup(fx.db, miamiManager, miami, b, base({ startTime: "17:00", endTime: "19:00" })))) as ValidationError;
    expect(err.fieldErrors?.roomId?.code).toBe("roomBusy");
    await updateGroup(fx.db, miamiManager, miami, b, base({ startTime: "17:45", endTime: "18:30" }));
    const g = await getGroup(fx.db, miamiManager, miami, b);
    expect(g.startTime).toBe("17:45");
    expect(g.endTime).toBe("18:30");
  });

  it("frees the slot on deactivate and re-checks on reactivate", async () => {
    await setGroupActive(fx.db, miamiManager, miami, a, false);
    const e = await createGroup(fx.db, miamiManager, miami, base({ startTime: "16:00", endTime: "17:00" }));
    const err = (await failure(setGroupActive(fx.db, miamiManager, miami, a, true))) as ValidationError;
    expect(err.fieldErrors?.roomId?.code).toBe("roomBusy");
    // Reactivation shows only the toast, so the top-level payload must carry the params.
    expect(err.payload.code).toBe("roomBusy");
    expect(err.payload.params).toMatchObject({ room: "R1", day: { weekday: 6 }, from: { time: "16:00" }, to: { time: "17:00" } });
    expect(err.payload.params?.group).toHaveProperty("names");
    await setGroupActive(fx.db, miamiManager, miami, e.id, false);
    await setGroupActive(fx.db, miamiManager, miami, a, true);
  });

  it("blocks an edit that moves a group into a busy room", async () => {
    const busyRoom = await createGroup(fx.db, miamiManager, miami, base({ roomId: m.r2, weekdays: [3], startTime: "09:00", endTime: "10:00" }));
    const mover = await createGroup(fx.db, miamiManager, miami, base({ roomId: m.r1, weekdays: [3], startTime: "09:30", endTime: "10:30" }));
    const err = (await failure(updateGroup(fx.db, miamiManager, miami, mover.id, base({ roomId: m.r2, weekdays: [3], startTime: "09:30", endTime: "10:30" })))) as ValidationError;
    expect(err.fieldErrors?.roomId?.code).toBe("roomBusy");
    expect(err.payload.params?.room).toBe("R2");
    expect((await getGroup(fx.db, miamiManager, miami, mover.id)).room.id).toBe(m.r1);
    await setGroupActive(fx.db, miamiManager, miami, busyRoom.id, false);
    await setGroupActive(fx.db, miamiManager, miami, mover.id, false);
  });

  it("edits an inactive group freely, then re-checks when it is reactivated", async () => {
    const holder = await createGroup(fx.db, miamiManager, miami, base({ roomId: m.r2, weekdays: [1], startTime: "14:00", endTime: "15:00" }));
    const idle = await createGroup(fx.db, miamiManager, miami, base({ roomId: m.r1, weekdays: [1], startTime: "20:00", endTime: "21:00" }));
    await setGroupActive(fx.db, miamiManager, miami, idle.id, false);
    // Moved into the holder's slot while inactive: allowed, since it holds no room.
    await updateGroup(fx.db, miamiManager, miami, idle.id, base({ roomId: m.r2, weekdays: [1], startTime: "14:30", endTime: "15:30" }));
    const err = (await failure(setGroupActive(fx.db, miamiManager, miami, idle.id, true))) as ValidationError;
    expect(err.payload.code).toBe("roomBusy");
    expect(err.payload.params?.room).toBe("R2");
    await setGroupActive(fx.db, miamiManager, miami, holder.id, false);
    await setGroupActive(fx.db, miamiManager, miami, idle.id, true);
    await setGroupActive(fx.db, miamiManager, miami, idle.id, false);
  });

  it("a paused group still blocks its slot", async () => {
    await addGroupPause(fx.db, miamiManager, miami, a, { fromMonth: "2026-07", toMonth: "2026-08" });
    const err = (await failure(createGroup(fx.db, miamiManager, miami, base({ startTime: "16:30", endTime: "17:00" })))) as ValidationError;
    expect(err.fieldErrors?.roomId?.code).toBe("roomBusy");
  });

  it("only writes in a single branch", async () => {
    const err = await failure(createGroup(fx.db, owner, all, base()));
    expect(err).toBeInstanceOf(ForbiddenError);
    expect((err as ForbiddenError).payload.code).toBe("chooseBranch");
  });

  it("rejects ids from another branch", async () => {
    for (const [field, value] of [["roomId", s.room], ["levelId", s.level], ["subjectId", s.subject], ["teacherId", s.teacher]] as const) {
      const err = (await failure(createGroup(fx.db, miamiManager, miami, base({ [field]: value, weekdays: [3] })))) as ValidationError;
      expect(err.fieldErrors?.[field]?.code).toBe("notInBranch");
    }
  });

  it("stores Arabic-digit fee and time", async () => {
    const { id } = await createGroup(fx.db, miamiManager, miami, base({ monthlyFee: "٦٠", startTime: "٤:٣٠", endTime: "17:00", weekdays: [2], roomId: m.r2 }));
    const [row] = await fx.db.select().from(groups).where(eq(groups.id, id));
    expect(row.monthlyFee).toBe(6000);
    expect(row.startTime.slice(0, 5)).toBe("04:30");
    expect(row.endTime.slice(0, 5)).toBe("17:00");
    expect(row.showOnWebsite).toBe(false);
    const g = await getGroup(fx.db, miamiManager, miami, id);
    expect(g.startTime).toBe("04:30");
  });

  it("validates times, weekdays, fee and teacher activity", async () => {
    const cases: [Record<string, unknown>, string, string][] = [
      [{ endTime: "16:00" }, "endTime", "endBeforeStart"],
      [{ startTime: "xx" }, "startTime", "invalidTime"],
      [{ weekdays: [] }, "weekdays", "pickWeekday"],
      [{ weekdays: [7] }, "weekdays", "pickWeekday"],
      [{ monthlyFee: "abc" }, "monthlyFee", "invalidAmount"],
    ];
    for (const [over, field, code] of cases) {
      const err = (await failure(createGroup(fx.db, miamiManager, miami, base(over)))) as ValidationError;
      expect(err.fieldErrors?.[field]?.code).toBe(code);
    }
    const [t] = await fx.db.insert(teachers).values({ centerId: fx.miamiId, name: "off", active: false }).returning();
    const err = (await failure(createGroup(fx.db, miamiManager, miami, base({ teacherId: t.id, weekdays: [4] })))) as ValidationError;
    expect(err.fieldErrors?.teacherId?.code).toBe("teacherInactive");
    // an inactive teacher stays allowed on a group that already has them
    const [row] = await fx.db.select().from(groups).where(eq(groups.id, b));
    await fx.db.update(teachers).set({ active: false }).where(eq(teachers.id, row.teacherId));
    await updateGroup(fx.db, miamiManager, miami, b, base({ startTime: "17:45", endTime: "18:30" }));
    await fx.db.update(teachers).set({ active: true }).where(eq(teachers.id, row.teacherId));
  });

  it("lets the owner in all scope update a Seouf group, keeping its center", async () => {
    const { id } = await createGroup(fx.db, owner, seouf, { levelId: s.level, subjectId: s.subject, teacherId: s.teacher, roomId: s.room, weekdays: [1], startTime: "10:00", endTime: "11:00", monthlyFee: "50" });
    await updateGroup(fx.db, owner, all, id, { levelId: s.level, subjectId: s.subject, teacherId: s.teacher, roomId: s.room, weekdays: [1], startTime: "10:00", endTime: "12:00", monthlyFee: "55", showOnWebsite: true });
    const [row] = await fx.db.select().from(groups).where(eq(groups.id, id));
    expect(row.centerId).toBe(fx.seoufId);
    expect(row.monthlyFee).toBe(5500);
    expect(row.showOnWebsite).toBe(true);
    await expect(getGroup(fx.db, miamiManager, miami, id)).rejects.toBeInstanceOf(NotFoundError);
  });

  it("lets view-only staff list but not write", async () => {
    expect((await listGroups(fx.db, viewer, miami, {})).length).toBeGreaterThan(0);
    await expect(createGroup(fx.db, viewer, miami, base({ weekdays: [5] }))).rejects.toBeInstanceOf(ForbiddenError);
    await expect(setGroupActive(fx.db, viewer, miami, a, false)).rejects.toBeInstanceOf(ForbiddenError);
  });

  it("lets an editor (groups.edit) update and pause but not create", async () => {
    const slot = { weekdays: [1], startTime: "08:00", endTime: "09:00", roomId: m.r2 };
    const { id } = await createGroup(fx.db, miamiManager, miami, base(slot));
    await updateGroup(fx.db, editor, miami, id, base({ ...slot, monthlyFee: "70" }));
    const pause = await addGroupPause(fx.db, editor, miami, id, { fromMonth: "2027-07", toMonth: "2027-07" });
    expect(pause).toHaveProperty("id");
    const [row] = await fx.db.select().from(groups).where(eq(groups.id, id));
    expect(row.monthlyFee).toBe(7000);
    await expect(createGroup(fx.db, editor, miami, base({ weekdays: [2], startTime: "08:00", endTime: "09:00" }))).rejects.toBeInstanceOf(ForbiddenError);
  });

  it("lets an adder (groups.add) create but not deactivate", async () => {
    const { id } = await createGroup(fx.db, adder, miami, base({ weekdays: [3], startTime: "08:00", endTime: "09:00", roomId: m.r2 }));
    await expect(setGroupActive(fx.db, adder, miami, id, false)).rejects.toBeInstanceOf(ForbiddenError);
    await expect(updateGroup(fx.db, adder, miami, id, base({ weekdays: [3], startTime: "08:00", endTime: "09:00", roomId: m.r2 }))).rejects.toBeInstanceOf(ForbiddenError);
  });

  it("filters the list", async () => {
    const byRoom = await listGroups(fx.db, miamiManager, miami, { roomId: m.r2 });
    expect(byRoom.length).toBeGreaterThan(0);
    expect(byRoom.every((g) => g.room.id === m.r2)).toBe(true);
    expect((await listGroups(fx.db, miamiManager, miami, { q: "رياض" })).length).toBeGreaterThan(0);
    expect((await listGroups(fx.db, miamiManager, miami, { q: "Science" })).length).toBeGreaterThan(0);
    expect(await listGroups(fx.db, miamiManager, miami, { q: "100%" })).toEqual([]);
    expect((await listGroups(fx.db, miamiManager, miami, { roomId: "nope", levelId: "x" })).length).toBeGreaterThan(0);
    const active = await listGroups(fx.db, miamiManager, miami, {});
    await setGroupActive(fx.db, miamiManager, miami, a, false);
    const after = await listGroups(fx.db, miamiManager, miami, {});
    expect(after.length).toBe(active.length - 1);
    expect((await listGroups(fx.db, miamiManager, miami, { includeInactive: true })).length).toBeGreaterThanOrEqual(active.length);
    await setGroupActive(fx.db, miamiManager, miami, a, true);
    expect((await listGroups(fx.db, owner, all, {})).some((g) => g.centerId === fx.seoufId)).toBe(true);
  });

  it("offers form options for the center", async () => {
    const o = await groupFormOptions(fx.db, miamiManager, fx.miamiId);
    expect(o.rooms.map((r) => r.name)).toEqual(["R1", "R2"]);
    expect(o.teachers.every((t) => t.active)).toBe(true);
  });

  it("manages pauses", async () => {
    const [{ id: g }] = [await createGroup(fx.db, miamiManager, miami, base({ weekdays: [5], roomId: m.r2 }))];
    const first = await addGroupPause(fx.db, miamiManager, miami, g, { fromMonth: "2026-07", toMonth: "2026-08", reason: "summer" });
    const err = (await failure(addGroupPause(fx.db, miamiManager, miami, g, { fromMonth: "2026-08", toMonth: "2026-09" }))) as ValidationError;
    expect(err.fieldErrors?.fromMonth?.code ?? err.payload.code).toBe("pauseOverlap");
    const order = (await failure(addGroupPause(fx.db, miamiManager, miami, g, { fromMonth: "2026-09", toMonth: "2026-07" }))) as ValidationError;
    expect(order.fieldErrors?.toMonth?.code).toBe("pauseOrder");
    expect(((await failure(addGroupPause(fx.db, miamiManager, miami, g, { fromMonth: "2026-13", toMonth: "2026-14" }))) as ValidationError).fieldErrors?.fromMonth).toBeDefined();
    expect((await getGroup(fx.db, miamiManager, miami, g)).pauses).toHaveLength(1);
    await expect(deleteGroupPause(fx.db, viewer, miami, first.id)).rejects.toBeInstanceOf(ForbiddenError);
    await expect(deleteGroupPause(fx.db, miamiManager, seouf, first.id)).rejects.toBeInstanceOf(NotFoundError);
    await deleteGroupPause(fx.db, miamiManager, miami, first.id);
    const logs = await fx.db.select().from(activityLog).where(and(eq(activityLog.action, "group.pause.delete")));
    expect(logs).toHaveLength(1);
    expect((await getGroup(fx.db, miamiManager, miami, g)).pauses).toHaveLength(0);
  });

  it("serializes concurrent saves into one room", async () => {
    const mk = (x: string) => createGroup(fx.db, miamiManager, miami, base({ roomId: m.r1, weekdays: [4], startTime: "12:00", endTime: "13:00", subjectId: x }));
    const results = await Promise.allSettled([mk(m.subject), mk(m.subjectEn)]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
  });
});
