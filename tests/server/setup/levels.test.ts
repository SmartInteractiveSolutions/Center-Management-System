import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { groups, levels, rooms, subjects, teachers } from "@/db/schema";
import { ValidationError } from "@/lib/errors";
import { createLevel, deleteLevel, listLevels, updateLevel } from "@/server/setup/levels";
import { namedItemsSuite } from "../../helpers/named-items-suite";

const ctx = namedItemsSuite({
  kind: "level",
  area: "levels",
  table: levels,
  list: listLevels,
  create: createLevel,
  update: updateLevel,
  remove: deleteLevel,
});

async function fieldErrors(p: Promise<unknown>) {
  const err = await p.then(() => null, (e: unknown) => e);
  expect(err).toBeInstanceOf(ValidationError);
  return (err as ValidationError).fieldErrors;
}

describe("levels service: level-only cases", () => {
  it("stores the sort order, accepting Arabic digits, and defaults it to 0", async () => {
    const miami = await ctx.miami();
    const { id } = await createLevel(ctx.fx.db, ctx.miamiManager, miami, { name: "ordered", sortOrder: "٣" });
    const { id: plain } = await createLevel(ctx.fx.db, ctx.miamiManager, miami, { name: "defaulted" });
    const rows = await ctx.fx.db.select().from(levels);
    expect(rows.find((r) => r.id === id)?.sortOrder).toBe(3);
    expect(rows.find((r) => r.id === plain)?.sortOrder).toBe(0);
  });

  it("rejects an out-of-range or non-whole sort order", async () => {
    const miami = await ctx.miami();
    for (const sortOrder of ["1000", "-1", "1.5", "abc", 1000]) {
      expect((await fieldErrors(createLevel(ctx.fx.db, ctx.miamiManager, miami, { name: "v", sortOrder })))?.sortOrder?.code).toBe("invalidNumber");
    }
  });

  it("updates the sort order", async () => {
    const miami = await ctx.miami();
    const { id } = await createLevel(ctx.fx.db, ctx.miamiManager, miami, { name: "reorder" });
    await updateLevel(ctx.fx.db, ctx.miamiManager, miami, id, { name: "reorder", sortOrder: 5 });
    const [row] = await ctx.fx.db.select().from(levels).where(eq(levels.id, id));
    expect(row.sortOrder).toBe(5);
  });

  it("lists by sort order, then name", async () => {
    const miami = await ctx.miami();
    await createLevel(ctx.fx.db, ctx.miamiManager, miami, { name: "list-b", sortOrder: 2 });
    await createLevel(ctx.fx.db, ctx.miamiManager, miami, { name: "list-a", sortOrder: 2 });
    await createLevel(ctx.fx.db, ctx.miamiManager, miami, { name: "list-first", sortOrder: 1 });
    const names = (await listLevels(ctx.fx.db, ctx.miamiManager, miami)).filter((l) => l.name.startsWith("list-")).map((l) => l.name);
    expect(names).toEqual(["list-first", "list-a", "list-b"]);
  });

  it("refuses to delete a level used by a group", async () => {
    const { fx } = ctx;
    const miami = await ctx.miami();
    const { id: used } = await createLevel(fx.db, ctx.miamiManager, miami, { name: "used-level" });
    const [subject] = await fx.db.insert(subjects).values({ centerId: fx.miamiId, name: "s-for-level" }).returning();
    const [room] = await fx.db.insert(rooms).values({ centerId: fx.miamiId, name: "r-for-level", capacity: 10 }).returning();
    const [teacher] = await fx.db.insert(teachers).values({ centerId: fx.miamiId, name: "t-for-level" }).returning();
    await fx.db.insert(groups).values({
      centerId: fx.miamiId, levelId: used, subjectId: subject.id, teacherId: teacher.id, roomId: room.id,
      weekdays: [6], startTime: "10:00", endTime: "11:00", monthlyFee: 10000,
    });
    const err = await deleteLevel(fx.db, ctx.miamiManager, miami, used).then(() => null, (e: unknown) => e);
    expect(err).toBeInstanceOf(ValidationError);
    expect((err as ValidationError).payload.code).toBe("levelInUse");
  });
});
