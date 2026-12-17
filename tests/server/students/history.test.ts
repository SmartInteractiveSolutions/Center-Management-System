import { beforeAll, describe, expect, it } from "vitest";
import { activityLog } from "@/db/schema";
import { ForbiddenError, NotFoundError } from "@/lib/errors";
import type { Actor } from "@/server/actor";
import type { CenterScope } from "@/server/scope";
import { assignNewCard } from "@/server/students/cards";
import { enrollStudent } from "@/server/students/enrollments";
import { HISTORY_LIMIT, studentBranchOptions, studentHistory } from "@/server/students/student-reads";
import { createFixture, makeActor, makeBatch, makeGroup, makeStudent, type Fixture } from "../../helpers/fixtures";
import { testScope } from "../../helpers/scope";

let fx: Fixture;
let owner: Actor;
let viewer: Actor;
let miami: CenterScope;
let seouf: CenterScope;
let all: CenterScope;

beforeAll(async () => {
  fx = await createFixture();
  owner = await makeActor(fx, { role: "owner", username: "owner1" });
  viewer = await makeActor(fx, { role: "staff", center: "miami", username: "mviewer", permissions: ["students.view"] });
  miami = await testScope(fx, fx.miamiId);
  seouf = await testScope(fx, fx.seoufId);
  all = await testScope(fx, "all");
});

async function failure(p: Promise<unknown>) {
  const err = await p.then(() => null, (e: unknown) => e);
  expect(err).not.toBeNull();
  return err;
}

describe("studentHistory", () => {
  it("lists the student's own entries newest first, with the actor and the enrolment's group", async () => {
    const s = await makeStudent(fx, "miami");
    const other = await makeStudent(fx, "miami");
    const g = await makeGroup(fx, "miami");
    await enrollStudent(fx.db, owner, miami, s.id, { groupId: g.id });
    await enrollStudent(fx.db, owner, miami, other.id, { groupId: g.id });
    const [fresh] = (await makeBatch(fx, "miami", 1)).codes;
    await assignNewCard(fx.db, owner, miami, s.id, fresh);

    const h = await studentHistory(fx.db, viewer, miami, s.id);
    expect(h.map((e) => e.action)).toEqual(["student.card_replace", "enrollment.create"]);
    expect(h[0]).toMatchObject({ actorName: "owner1", details: { from: s.code, to: fresh }, group: null });
    expect(h[1].group?.startTime).toBe("15:00");
    expect(h[1].details.groupId).toBe(g.id);
  });

  it("keeps the newest 50", async () => {
    const s = await makeStudent(fx, "miami");
    await fx.db.insert(activityLog).values(
      Array.from({ length: HISTORY_LIMIT + 5 }, (_, i) => ({
        centerId: fx.miamiId,
        action: "student.update",
        entity: "student",
        entityId: s.id,
        details: { n: i },
        createdAt: new Date(Date.UTC(2026, 0, 1, 0, i)),
      })),
    );
    const h = await studentHistory(fx.db, viewer, miami, s.id);
    expect(h).toHaveLength(HISTORY_LIMIT);
    expect(h[0].details.n).toBe(HISTORY_LIMIT + 4);
  });

  it("money entries: listed for everyone, their details only with payments.view, whatever the action", async () => {
    const s = await makeStudent(fx, "miami");
    const g = await makeGroup(fx, "miami");
    const details = { code: s.code, amount: 6000, from: 6000, to: 5000, reason: "ظروف خاصة", groupId: g.id };
    const money = [
      "payment.collect", "payment.void", "payment.refund",
      "charge.waive", "charge.adjust", "charge.autoWaive",
      // Not recorded yet: a later action of these families is covered too.
      "payments.later", "charges.bulk", "refund.create", "requirement.update", "requirementCharge.add",
    ];
    const other = ["student.update", "enrollment.create"];
    await fx.db.insert(activityLog).values(
      [...money, ...other].map((action) => ({
        centerId: fx.miamiId, action, entity: "student", entityId: s.id, details,
      })),
    );
    const cashier = await makeActor(fx, {
      role: "staff", center: "miami", username: "mcashier", permissions: ["students.view", "payments.view"],
    });

    const hidden = await studentHistory(fx.db, viewer, miami, s.id);
    expect(hidden.map((e) => e.action).sort()).toEqual([...money, ...other].sort());
    for (const e of hidden) {
      if (money.includes(e.action)) expect(e, e.action).toMatchObject({ details: {}, group: null });
      else expect(e.details, e.action).toEqual(details);
    }
    expect(hidden.filter((e) => JSON.stringify(e).includes("ظروف")).map((e) => e.action).sort()).toEqual([...other].sort());

    for (const e of await studentHistory(fx.db, cashier, miami, s.id)) expect(e.details, e.action).toEqual(details);
  });

  it("another branch's student is not found; needs students.view", async () => {
    const s = await makeStudent(fx, "seouf");
    expect(await failure(studentHistory(fx.db, owner, miami, s.id))).toBeInstanceOf(NotFoundError);
    const noView = await makeActor(fx, { role: "staff", center: "miami", username: "nobody", permissions: ["groups.view"] });
    expect(await failure(studentHistory(fx.db, noView, miami, s.id))).toBeInstanceOf(ForbiddenError);
  });
});

describe("studentBranchOptions", () => {
  it("gives the student's branch's levels and groups with their fees, in All branches too", async () => {
    const g = await makeGroup(fx, "seouf", { monthlyFee: 25000 });
    const opts = await studentBranchOptions(fx.db, owner, all, fx.seoufId);
    expect(opts.groups.find((o) => o.id === g.id)).toMatchObject({ monthlyFee: 25000, levelId: g.levelId });
    expect(opts.levels.map((l) => l.id)).toContain(g.levelId);
  });

  it("needs students.edit; a branch outside the scope is not found", async () => {
    expect(await failure(studentBranchOptions(fx.db, viewer, miami, fx.miamiId))).toBeInstanceOf(ForbiddenError);
    expect(await failure(studentBranchOptions(fx.db, owner, seouf, fx.miamiId))).toBeInstanceOf(NotFoundError);
  });
});
