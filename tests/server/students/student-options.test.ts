import { beforeAll, describe, expect, it } from "vitest";
import { levels } from "@/db/schema";
import { ForbiddenError } from "@/lib/errors";
import type { Actor } from "@/server/actor";
import type { CenterScope } from "@/server/scope";
import { studentFormOptions } from "@/server/students/student-reads";
import { createFixture, makeActor, makeGroup, type Fixture } from "../../helpers/fixtures";
import { testScope } from "../../helpers/scope";

// The Students page filters and the «طالب جديد» popup need the branch's levels and groups,
// for desk staff who may hold students.add or students.view without levels.view or groups.view.

let fx: Fixture;
let desk: Actor;
let viewer: Actor;
let outsider: Actor;
let miami: CenterScope;
let all: CenterScope;

beforeAll(async () => {
  fx = await createFixture();
  desk = await makeActor(fx, { role: "staff", center: "miami", username: "mdesk", permissions: ["students.add"] });
  viewer = await makeActor(fx, { role: "staff", center: "miami", username: "mview", permissions: ["students.view"] });
  outsider = await makeActor(fx, { role: "staff", center: "miami", username: "mrooms", permissions: ["rooms.view"] });
  miami = await testScope(fx, fx.miamiId);
  all = await testScope(fx, "all");
});

describe("studentFormOptions", () => {
  it("gives the branch's levels and groups (with their names' parts) under students.add or students.view alone", async () => {
    const active = await makeGroup(fx, "miami");
    const stopped = await makeGroup(fx, "miami", { active: false });
    const seouf = await makeGroup(fx, "seouf");

    for (const actor of [desk, viewer]) {
      const opts = await studentFormOptions(fx.db, actor, miami);
      const ids = opts.groups.map((g) => g.id);
      expect(ids).toContain(active.id);
      expect(ids).toContain(stopped.id);
      expect(ids).not.toContain(seouf.id);
      expect(opts.levels.map((l) => l.id)).toEqual(expect.arrayContaining([active.levelId, stopped.levelId]));
      expect(opts.levels.map((l) => l.id)).not.toContain(seouf.levelId);

      const a = opts.groups.find((g) => g.id === active.id)!;
      expect(a.active).toBe(true);
      expect(a.levelId).toBe(active.levelId);
      expect(a.group.startTime).toBe("15:00");
      expect(a.group.weekdays).toEqual([6]);
      expect(a.group.subject.name).toBeTruthy();
      expect(opts.groups.find((g) => g.id === stopped.id)!.active).toBe(false);
    }
  });

  it("orders levels, and groups by their level, by the branch's sort order before the name", async () => {
    // Alphabetically "Alpha" comes first; the branch put "Beta" first.
    const [alpha] = await fx.db
      .insert(levels)
      .values({ centerId: fx.miamiId, name: "Alpha", sortOrder: 9 })
      .returning({ id: levels.id });
    const [beta] = await fx.db
      .insert(levels)
      .values({ centerId: fx.miamiId, name: "Beta", sortOrder: 8 })
      .returning({ id: levels.id });
    const ga = await makeGroup(fx, "miami", { levelId: alpha.id });
    const gb = await makeGroup(fx, "miami", { levelId: beta.id });

    const opts = await studentFormOptions(fx.db, desk, miami);
    const levelIds = opts.levels.map((l) => l.id).filter((id) => id === alpha.id || id === beta.id);
    expect(levelIds).toEqual([beta.id, alpha.id]);
    const groupIds = opts.groups.map((g) => g.id).filter((id) => id === ga.id || id === gb.id);
    expect(groupIds).toEqual([gb.id, ga.id]);
  });

  it("needs students.view or students.add, and one branch", async () => {
    await expect(studentFormOptions(fx.db, outsider, miami)).rejects.toBeInstanceOf(ForbiddenError);
    const err = await studentFormOptions(fx.db, fx.developer, all).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ForbiddenError);
    expect((err as ForbiddenError).payload.code).toBe("chooseBranch");
  });
});
