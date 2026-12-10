import { beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { enrollments, levels, rooms, students, subjects, teachers } from "@/db/schema";
import type { Actor } from "@/server/actor";
import type { CenterScope } from "@/server/scope";
import { addGroupPause, createGroup } from "@/server/setup/groups";
import { todaySessions } from "@/server/setup/today";
import { createFixture, makeActor, makeStudent, type Fixture } from "../../helpers/fixtures";
import { testScope } from "../../helpers/scope";

let fx: Fixture;
let manager: Actor;
let nobody: Actor;
let miami: CenterScope;
let ids: { level: string; subject: string; teacher: string; room: string; room2: string };

const mk = (over: Record<string, unknown>) =>
  createGroup(fx.db, manager, miami, {
    levelId: ids.level,
    subjectId: ids.subject,
    teacherId: ids.teacher,
    roomId: ids.room,
    weekdays: [6],
    startTime: "16:00",
    endTime: "17:00",
    monthlyFee: "50",
    ...over,
  });

beforeAll(async () => {
  fx = await createFixture();
  manager = await makeActor(fx, { role: "manager", center: "miami", username: "mmanager" });
  nobody = await makeActor(fx, { role: "staff", center: "miami", username: "nobody" });
  miami = await testScope(fx, fx.miamiId);
  const c = fx.miamiId;
  const [level] = await fx.db.insert(levels).values({ centerId: c, name: "L" }).returning();
  const [subject] = await fx.db.insert(subjects).values({ centerId: c, name: "S" }).returning();
  const [teacher] = await fx.db.insert(teachers).values({ centerId: c, name: "T" }).returning();
  const [room] = await fx.db.insert(rooms).values({ centerId: c, name: "R1", capacity: 20 }).returning();
  const [room2] = await fx.db.insert(rooms).values({ centerId: c, name: "R2", capacity: 25 }).returning();
  ids = { level: level.id, subject: subject.id, teacher: teacher.id, room: room.id, room2: room2.id };
});

describe("todaySessions", () => {
  const now = new Date("2026-12-12T08:00:00Z"); // Saturday in Cairo

  it("returns today's groups by start time, minus paused and other-day groups", async () => {
    await mk({ startTime: "18:00", endTime: "19:00" });
    await mk({ startTime: "09:00", endTime: "10:00" });
    await mk({ weekdays: [0], startTime: "09:00", endTime: "10:00" }); // Sunday
    const paused = await mk({ roomId: ids.room2 });
    await addGroupPause(fx.db, manager, miami, paused.id, { fromMonth: "2026-12", toMonth: "2026-12" });
    const rows = await todaySessions(fx.db, manager, miami, now);
    expect(rows.map((r) => r.startTime)).toEqual(["09:00", "18:00"]);
    expect(rows[0].room).toEqual({ name: "R1", capacity: 20 });
    expect(rows[0].level?.name).toBe("L");
  });

  it("uses the Cairo date, not UTC", async () => {
    // 22:30Z on Friday is already Saturday 00:30 in Cairo (UTC+2)
    const rows = await todaySessions(fx.db, manager, miami, new Date("2026-12-11T22:30:00Z"));
    expect(rows).toHaveLength(2);
  });

  it("counts each session's enrolled students: open enrolments of visible, active students", async () => {
    const group = await mk({ startTime: "07:00", endTime: "08:00", roomId: ids.room2 });
    const live = await makeStudent(fx, "miami");
    const inactive = await makeStudent(fx, "miami");
    const deleted = await makeStudent(fx, "miami");
    const ended = await makeStudent(fx, "miami");
    await fx.db.update(students).set({ status: "inactive" }).where(eq(students.id, inactive.id));
    await fx.db.update(students).set({ deletedAt: new Date() }).where(eq(students.id, deleted.id));
    for (const st of [live, inactive, deleted, ended]) {
      await fx.db.insert(enrollments).values({
        centerId: fx.miamiId,
        studentId: st.id,
        groupId: group.id,
        startDate: "2026-12-01",
        endDate: st === ended ? "2026-12-05" : null,
      });
    }
    const rows = await todaySessions(fx.db, manager, miami, now);
    expect(rows.find((r) => r.groupId === group.id)?.enrolled).toBe(1);
    expect(rows.find((r) => r.startTime === "09:00")?.enrolled).toBe(0);
  });

  it("with rooms.view alone gives room, time and counts, without level, subject or teacher", async () => {
    const roomsOnly = await makeActor(fx, { role: "staff", center: "miami", username: "roomsonly", permissions: ["rooms.view"] });
    const rows = await todaySessions(fx.db, roomsOnly, miami, now);
    expect(rows.length).toBeGreaterThan(0);
    for (const r of rows) {
      expect(r.level).toBeNull();
      expect(r.subject).toBeNull();
      expect(r.teacher).toBeNull();
      expect(r.room.capacity).toBeGreaterThan(0);
    }
    expect(rows.find((r) => r.startTime === "07:00")?.enrolled).toBe(1);
  });

  it("returns nothing without groups.view", async () => {
    expect(await todaySessions(fx.db, nobody, miami, now)).toEqual([]);
  });
});
