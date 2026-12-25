import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { attendance, charges, classSessions, enrollments } from "@/db/schema";
import type { Actor } from "@/server/actor";
import { dashboardFigures } from "@/server/dashboard";
import { collectPayment } from "@/server/payments/collect";
import { voidPayment } from "@/server/payments/fixes";
import type { CenterScope } from "@/server/scope";
import { createFixture, makeActor, makeGroup, makeStudent, type Fixture } from "../helpers/fixtures";
import { testScope } from "../helpers/scope";
import { closeTestDb } from "../helpers/test-db";

// The admin home's numbers: today's attendance and money, what is owed, the latest receipts.

let fx: Fixture;
let owner: Actor;
let miami: CenterScope;
let seouf: CenterScope;
let all: CenterScope;

/** 2026-12-14 10:00 in Cairo. */
const NOW = new Date("2026-12-14T08:00:00Z");
/** 23:30 of the day before in Cairo, already the 13th in UTC too. */
const YESTERDAY = new Date("2026-12-13T21:30:00Z");

beforeAll(async () => {
  fx = await createFixture();
  owner = await makeActor(fx, { role: "owner", username: "owner1" });
  miami = await testScope(fx, fx.miamiId);
  seouf = await testScope(fx, fx.seoufId);
  all = await testScope(fx, "all");

  for (const branch of ["miami", "seouf"] as const) {
    const centerId = branch === "miami" ? fx.miamiId : fx.seoufId;
    const scope = branch === "miami" ? miami : seouf;
    const group = await makeGroup(fx, branch);
    const kids = [await makeStudent(fx, branch), await makeStudent(fx, branch), await makeStudent(fx, branch)];
    for (const k of kids) {
      const [e] = await fx.db
        .insert(enrollments)
        .values({ centerId, studentId: k.id, groupId: group.id, startDate: "2026-12-01" })
        .returning();
      await fx.db.insert(charges).values({
        centerId, studentId: k.id, kind: "monthly", enrollmentId: e.id, period: "2026-12", amount: 6000, dueDate: "2026-12-01",
      });
    }
    const [today] = await fx.db.insert(classSessions).values({ centerId, groupId: group.id, date: "2026-12-14" }).returning();
    const [before] = await fx.db.insert(classSessions).values({ centerId, groupId: group.id, date: "2026-12-07" }).returning();
    const mark = (sessionId: string, studentId: string, status: "present" | "late" | "absent") =>
      fx.db.insert(attendance).values({ centerId, sessionId, studentId, status, method: "manual" });
    await mark(today.id, kids[0].id, "present");
    await mark(today.id, kids[1].id, "late");
    await mark(today.id, kids[2].id, "absent");
    await mark(before.id, kids[2].id, "present");

    await collectPayment(fx.db, owner, scope, { studentId: kids[0].id, amount: 6000 }, YESTERDAY);
    await collectPayment(fx.db, owner, scope, { studentId: kids[1].id, amount: 2000 }, NOW);
    const wrong = await collectPayment(fx.db, owner, scope, { studentId: kids[2].id, amount: 5000 }, NOW);
    await voidPayment(fx.db, owner, scope, wrong.paymentId, "غلط", NOW);
  }
});
afterAll(async () => {
  await closeTestDb(fx.db);
});

describe("dashboardFigures", () => {
  it("counts today only, leaves out absences and cancelled receipts, and adds up what is owed", async () => {
    const f = await dashboardFigures(fx.db, owner, miami, NOW);
    expect(f.attendedToday).toBe(2);
    expect(f.collectedToday).toBe(2000);
    // 0 + 4000 + 6000: the cancelled receipt pays nothing.
    expect(f.owed).toBe(10_000);
    expect(f.recent?.map((r) => r.amount)).toEqual([2000, 6000]);
  });

  it("adds the branches up in All branches", async () => {
    const f = await dashboardFigures(fx.db, owner, all, NOW);
    expect(f).toMatchObject({ attendedToday: 4, collectedToday: 4000, owed: 20_000 });
    expect(f.recent).toHaveLength(4);
    expect(new Set(f.recent?.map((r) => r.branchName)).size).toBe(2);
  });

  it("gives null for what the actor may not see", async () => {
    const door = await makeActor(fx, { role: "staff", center: "miami", username: "door", permissions: ["attendance.view"] });
    expect(await dashboardFigures(fx.db, door, miami, NOW)).toEqual({ attendedToday: 2, collectedToday: null, owed: null, recent: null });
    const till = await makeActor(fx, { role: "staff", center: "miami", username: "till", permissions: ["payments.view"] });
    expect(await dashboardFigures(fx.db, till, miami, NOW)).toMatchObject({ attendedToday: null, collectedToday: 2000 });
  });
});
