import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  activityLog,
  centers,
  groupPauses,
  groups,
  levels,
  rooms,
  subjects,
  teacherPhotos,
  teachers,
  teacherSubjects,
} from "@/db/schema";
import { closeTestDb } from "../helpers/test-db";
import { createFixture, type Fixture } from "../helpers/fixtures";

function pgCode(err: unknown): string | undefined {
  let cur: unknown = err;
  while (cur && typeof cur === "object") {
    const e = cur as { code?: unknown; cause?: unknown };
    if (typeof e.code === "string" && /^[0-9A-Z]{5}$/.test(e.code)) return e.code;
    cur = e.cause;
  }
  return undefined;
}

async function codeOf(p: PromiseLike<unknown>): Promise<string | undefined> {
  try {
    await p;
  } catch (err) {
    return pgCode(err);
  }
  return undefined;
}

describe("step 2 schema", () => {
  let fx: Fixture;
  let miami: { level: string; subject: string; teacher: string; room: string };
  let seouf: { level: string; subject: string; teacher: string; room: string };

  async function seedCenter(centerId: string, tag: string) {
    const [level] = await fx.db.insert(levels).values({ centerId, name: `L-${tag}` }).returning();
    const [subject] = await fx.db.insert(subjects).values({ centerId, name: `S-${tag}` }).returning();
    const [teacher] = await fx.db.insert(teachers).values({ centerId, name: `T-${tag}` }).returning();
    const [room] = await fx.db.insert(rooms).values({ centerId, name: `R-${tag}`, capacity: 20 }).returning();
    return { level: level.id, subject: subject.id, teacher: teacher.id, room: room.id };
  }

  beforeAll(async () => {
    fx = await createFixture();
    miami = await seedCenter(fx.miamiId, "m");
    seouf = await seedCenter(fx.seoufId, "s");
  });
  afterAll(async () => {
    await closeTestDb(fx.db);
  });

  const groupValues = (over: Record<string, unknown> = {}) => ({
    centerId: fx.miamiId,
    levelId: miami.level,
    subjectId: miami.subject,
    teacherId: miami.teacher,
    roomId: miami.room,
    weekdays: [6, 1],
    startTime: "15:00",
    endTime: "16:00",
    monthlyFee: 6000,
    ...over,
  });
  const insertGroup = (over: Record<string, unknown> = {}) =>
    fx.db.insert(groups).values(groupValues(over) as typeof groups.$inferInsert);

  it("accepts a valid group", async () => {
    await insertGroup();
  });

  it("rejects cross-center references with 23503", async () => {
    expect(await codeOf(insertGroup({ roomId: seouf.room }))).toBe("23503");
    expect(await codeOf(insertGroup({ levelId: seouf.level }))).toBe("23503");
    expect(
      await codeOf(
        fx.db.insert(teacherSubjects).values({
          centerId: fx.miamiId,
          teacherId: miami.teacher,
          subjectId: seouf.subject,
        }),
      ),
    ).toBe("23503");
  });

  it("rejects bad schedule and fee values with 23514", async () => {
    expect(await codeOf(insertGroup({ weekdays: [] }))).toBe("23514");
    expect(await codeOf(insertGroup({ weekdays: [7] }))).toBe("23514");
    expect(await codeOf(insertGroup({ startTime: "16:00", endTime: "16:00" }))).toBe("23514");
    expect(await codeOf(insertGroup({ monthlyFee: -1 }))).toBe("23514");
  });

  it("checks room capacity and unique names per center", async () => {
    const mk = (centerId: string, name: string, capacity: number) =>
      fx.db.insert(rooms).values({ centerId, name, capacity });
    expect(await codeOf(mk(fx.miamiId, "cap0", 0))).toBe("23514");
    expect(await codeOf(mk(fx.miamiId, "cap501", 501))).toBe("23514");
    await mk(fx.miamiId, "dup", 10);
    expect(await codeOf(mk(fx.miamiId, "dup", 10))).toBe("23505");
    await mk(fx.seoufId, "dup", 10);
  });

  it("checks pause months", async () => {
    const [g] = await fx.db.insert(groups).values(groupValues({ startTime: "10:00", endTime: "11:00" }) as typeof groups.$inferInsert).returning();
    const mk = (fromMonth: string, toMonth: string) =>
      fx.db.insert(groupPauses).values({ centerId: fx.miamiId, groupId: g.id, fromMonth, toMonth });
    expect(await codeOf(mk("2026-13", "2026-13"))).toBe("23514");
    expect(await codeOf(mk("2026-08", "2026-07"))).toBe("23514");
    await mk("2026-07", "2026-08");
  });

  it("checks center code and prefix formats", async () => {
    const mk = (code: string, codePrefix: string) =>
      fx.db.insert(centers).values({ code, name: "X", codePrefix });
    expect(await codeOf(mk("okcode", "m"))).toBe("23514");
    expect(await codeOf(mk("okcode2", "ABCD"))).toBe("23514");
    expect(await codeOf(mk("Miami", "QQ"))).toBe("23514");
    await mk("mi-2", "MI");
  });

  it("restricts deleting a room used by a group", async () => {
    const [room] = await fx.db.insert(rooms).values({ centerId: fx.miamiId, name: "used", capacity: 5 }).returning();
    await insertGroup({ roomId: room.id, startTime: "08:00", endTime: "09:00" });
    // ON DELETE RESTRICT raises restrict_violation (23001); NO ACTION would raise 23503.
    expect(await codeOf(fx.db.delete(rooms).where(eq(rooms.id, room.id)))).toBe("23001");
  });

  it("limits photo size and type", async () => {
    const mk = (bytes: Buffer, contentType = "image/png") =>
      fx.db.insert(teacherPhotos).values({ teacherId: miami.teacher, centerId: fx.miamiId, contentType, bytes });
    expect(await codeOf(mk(Buffer.alloc(2 * 1024 * 1024 + 1)))).toBe("23514");
    expect(await codeOf(mk(Buffer.alloc(10), "image/gif"))).toBe("23514");
    await mk(Buffer.alloc(10));
  });

  it("sets activity_log.center_id to null when the center is deleted", async () => {
    const [c] = await fx.db.insert(centers).values({ code: "tmp-c", name: "Tmp", codePrefix: "TC" }).returning();
    const [row] = await fx.db
      .insert(activityLog)
      .values({ centerId: c.id, action: "x", entity: "center" })
      .returning({ id: activityLog.id });
    await fx.db.delete(centers).where(eq(centers.id, c.id));
    const [after] = await fx.db.select().from(activityLog).where(eq(activityLog.id, row.id));
    expect(after.centerId).toBeNull();
    expect(after.details).toEqual({});
  });
});
