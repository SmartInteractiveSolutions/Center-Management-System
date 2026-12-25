import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { classSessions, groupPauses, groups } from "@/db/schema";
import { ForbiddenError } from "@/lib/errors";
import type { Actor } from "@/server/actor";
import type { CenterScope } from "@/server/scope";
import { daySchedule, slotState, weekOf } from "@/server/setup/schedule";
import { createFixture, makeActor, makeGroup, type Fixture } from "../../helpers/fixtures";
import { testScope } from "../../helpers/scope";
import { closeTestDb } from "../../helpers/test-db";

let fx: Fixture;
let manager: Actor;
let owner: Actor;
let miami: CenterScope;
let all: CenterScope;
let early: string;
let late: string;

/** Saturday 2026-12-12, 15:30 in Cairo: the fixture's groups meet on Saturdays 15:00–16:00. */
const NOW = new Date("2026-12-12T13:30:00Z");
const SATURDAY = "2026-12-12";

beforeAll(async () => {
  fx = await createFixture();
  manager = await makeActor(fx, { role: "manager", center: "miami", username: "mgr" });
  owner = await makeActor(fx, { role: "owner", username: "owner1" });
  miami = await testScope(fx, fx.miamiId);
  all = await testScope(fx, "all");
  late = (await makeGroup(fx, "miami")).id;
  await fx.db.update(groups).set({ startTime: "18:00", endTime: "19:00" }).where(eq(groups.id, late));
  early = (await makeGroup(fx, "miami")).id;
  await makeGroup(fx, "seouf");
  await makeGroup(fx, "miami", { active: false });
  const paused = (await makeGroup(fx, "miami")).id;
  await fx.db.insert(groupPauses).values({ centerId: fx.miamiId, groupId: paused, fromMonth: "2026-12", toMonth: "2026-12" });
  await fx.db.insert(classSessions).values({ centerId: fx.miamiId, groupId: early, date: SATURDAY });
});
afterAll(async () => {
  await closeTestDb(fx.db);
});

describe("daySchedule", () => {
  it("lists the day's running groups by time with their state and attendance", async () => {
    const rows = await daySchedule(fx.db, manager, miami, SATURDAY, NOW);
    expect(rows.map((r) => [r.groupId, r.state, r.session?.closed ?? null])).toEqual([
      [early, "now", false],
      [late, "next", null],
    ]);
  });

  it("has no state on another day, and nothing on a day without classes", async () => {
    const next = await daySchedule(fx.db, manager, miami, "2026-12-19", NOW);
    expect(next.map((r) => [r.state, r.session])).toEqual([[null, null], [null, null]]);
    expect(await daySchedule(fx.db, manager, miami, "2026-12-13", NOW)).toEqual([]);
    // The pause covers December only.
    expect(await daySchedule(fx.db, manager, miami, "2027-01-02", NOW)).toHaveLength(3);
  });

  it("names each branch in All branches", async () => {
    const rows = await daySchedule(fx.db, owner, all, SATURDAY, NOW);
    expect(rows).toHaveLength(3);
    expect(new Set(rows.map((r) => r.branchName)).size).toBe(2);
  });

  it("needs groups.view, and hides attendance from someone who may not see it", async () => {
    const viewer = await makeActor(fx, { role: "staff", center: "miami", username: "gview", permissions: ["groups.view"] });
    expect((await daySchedule(fx.db, viewer, miami, SATURDAY, NOW))[0].session).toBeNull();
    const none = await makeActor(fx, { role: "staff", center: "miami", username: "rview", permissions: ["rooms.view"] });
    await expect(daySchedule(fx.db, none, miami, SATURDAY, NOW)).rejects.toBeInstanceOf(ForbiddenError);
  });
});

describe("the week and the clock", () => {
  it("runs a week from Saturday to Friday", () => {
    for (const d of ["2026-12-12", "2026-12-15", "2026-12-18"]) {
      expect([weekOf(d)[0], weekOf(d)[6]]).toEqual(["2026-12-12", "2026-12-18"]);
    }
  });
  it("is on from the start to just before the end", () => {
    const s = { startTime: "15:00", endTime: "16:00" };
    const at = (iso: string) => slotState(s, new Date(iso));
    expect(at("2026-12-12T12:59:59Z")).toBe("next");
    expect(at("2026-12-12T13:00:00Z")).toBe("now");
    expect(at("2026-12-12T13:59:59Z")).toBe("now");
    expect(at("2026-12-12T14:00:00Z")).toBe("done");
  });
});
