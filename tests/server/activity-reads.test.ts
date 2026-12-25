import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { activityFacts, activityHref, activityTitle } from "@/components/activity/describe";
import { activityLog } from "@/db/schema";
import ar from "@/i18n/dictionaries/ar.json";
import en from "@/i18n/dictionaries/en.json";
import type { Dictionary } from "@/i18n/get-dictionary";
import { ForbiddenError, ValidationError } from "@/lib/errors";
import type { Actor } from "@/server/actor";
import { ACTIVITY_ACTIONS, recordActivity } from "@/server/activity";
import { ACTIVITY_AREAS, ACTIVITY_PAGE, activityPeople, listActivity } from "@/server/activity-reads";
import type { CenterScope } from "@/server/scope";
import { createFixture, makeActor, makeGroup, makeStudent, type Fixture } from "../helpers/fixtures";
import { testScope } from "../helpers/scope";
import { closeTestDb } from "../helpers/test-db";

let fx: Fixture;
let owner: Actor;
let manager: Actor;
let auditor: Actor;
let miami: CenterScope;
let seouf: CenterScope;
let all: CenterScope;
let studentId: string;
let groupId: string;

const DAY = { from: "2026-12-14", to: "2026-12-14" };

beforeAll(async () => {
  fx = await createFixture();
  owner = await makeActor(fx, { role: "owner", username: "owner1" });
  manager = await makeActor(fx, { role: "manager", center: "miami", username: "mgr" });
  auditor = await makeActor(fx, { role: "staff", center: "miami", username: "audit", permissions: ["activityLog.view"] });
  miami = await testScope(fx, fx.miamiId);
  seouf = await testScope(fx, fx.seoufId);
  all = await testScope(fx, "all");
  await fx.db.delete(activityLog);

  studentId = (await makeStudent(fx, "miami", { name: "سلمى أحمد" })).id;
  groupId = (await makeGroup(fx, "miami")).id;
  const at = (iso: string) => new Date(iso);
  await fx.db.insert(activityLog).values([
    { centerId: fx.miamiId, userId: manager.userId, action: "payment.collect", entity: "student", entityId: studentId, details: { code: "M-000001", receiptNo: 7, amount: 25_000 }, createdAt: at("2026-12-14T08:00:00Z") },
    { centerId: fx.miamiId, userId: owner.userId, action: "group.create", entity: "group", entityId: groupId, details: { weekdays: [6] }, createdAt: at("2026-12-14T09:00:00Z") },
    // 00:30 in Cairo on the 15th, though still the 14th in UTC.
    { centerId: fx.miamiId, userId: null, action: "attendance.autoClose", entity: "class_session", entityId: null, details: { groupId, markedAbsent: 3 }, createdAt: at("2026-12-14T22:30:00Z") },
    { centerId: fx.seoufId, userId: owner.userId, action: "room.create", entity: "room", entityId: null, details: { name: "قاعة 9" }, createdAt: at("2026-12-14T10:00:00Z") },
    { centerId: null, userId: null, action: "branch.purge", entity: "branch", entityId: null, details: { name: "قديم" }, createdAt: at("2026-12-14T11:00:00Z") },
  ]);
});
afterAll(async () => {
  await closeTestDb(fx.db);
});

const actions = async (actor: Actor, scope: CenterScope, q: Partial<Parameters<typeof listActivity>[3]> = {}) =>
  (await listActivity(fx.db, actor, scope, { ...DAY, ...q })).rows.map((r) => r.action);

describe("listActivity", () => {
  it("shows one branch's Cairo day, newest first, never another branch's or a gone branch's", async () => {
    expect(await actions(manager, miami)).toEqual(["group.create", "payment.collect"]);
    expect(await actions(manager, miami, { to: "2026-12-15" })).toEqual(["attendance.autoClose", "group.create", "payment.collect"]);
    expect(await actions(owner, seouf)).toEqual(["room.create"]);
  });

  it("shows every branch in All branches, with what belongs to none any more", async () => {
    expect(await actions(owner, all)).toEqual(["branch.purge", "room.create", "group.create", "payment.collect"]);
  });

  it("filters by kind and by person", async () => {
    expect(await actions(owner, all, { area: "payments" })).toEqual(["payment.collect"]);
    expect(await actions(owner, all, { area: "setup" })).toEqual(["room.create", "group.create"]);
    expect(await actions(owner, all, { userId: owner.userId })).toEqual(["room.create", "group.create"]);
  });

  it("names the student and the group, and hides money from someone who may not see payments", async () => {
    const [group, paid] = (await listActivity(fx.db, manager, miami, DAY)).rows;
    expect(paid).toMatchObject({ studentName: "سلمى أحمد", by: "mgr", details: { amount: 25_000, receiptNo: 7 } });
    expect(group.group?.startTime).toBe("15:00");
    const hidden = (await listActivity(fx.db, auditor, miami, DAY)).rows[1];
    expect(hidden).toMatchObject({ action: "payment.collect", studentName: "سلمى أحمد", details: {} });
  });

  it("pages through a long log without repeating or losing a line", async () => {
    const day = { from: "2026-11-02", to: "2026-11-02" };
    await fx.db.insert(activityLog).values(
      Array.from({ length: ACTIVITY_PAGE + 7 }, (_, i) => ({
        centerId: fx.seoufId, userId: owner.userId, action: "room.update", entity: "room", details: { name: `r${i}` },
        // Many at the same instant: the order still has to be steady.
        createdAt: new Date(Date.UTC(2026, 10, 2, 9, Math.floor(i / 10))),
      })),
    );
    const one = await listActivity(fx.db, owner, seouf, { ...day, page: 1 });
    const two = await listActivity(fx.db, owner, seouf, { ...day, page: 2 });
    expect([one.total, one.rows.length, two.rows.length]).toEqual([ACTIVITY_PAGE + 7, ACTIVITY_PAGE, 7]);
    expect(new Set([...one.rows, ...two.rows].map((r) => r.id)).size).toBe(ACTIVITY_PAGE + 7);
  });

  it("needs the permission and real dates", async () => {
    const other = await makeActor(fx, { role: "staff", center: "miami", username: "none", permissions: ["students.view"] });
    await expect(listActivity(fx.db, other, miami, DAY)).rejects.toBeInstanceOf(ForbiddenError);
    await expect(activityPeople(fx.db, other, miami)).rejects.toBeInstanceOf(ForbiddenError);
    await expect(listActivity(fx.db, manager, miami, { from: "2026-02-30", to: "2026-12-14" })).rejects.toBeInstanceOf(ValidationError);
  });

  it("offers only the people of the scope's log", async () => {
    expect((await activityPeople(fx.db, manager, miami)).map((p) => p.name)).toEqual(["mgr", "owner1"]);
    expect((await activityPeople(fx.db, owner, seouf)).map((p) => p.name)).toEqual(["owner1"]);
  });
});

describe("the log's words", () => {
  for (const [locale, raw] of [["ar", ar], ["en", en]] as const) {
    const dict = raw as unknown as Dictionary;
    it(`${locale}: has words for every action, and every action has a kind`, () => {
      expect(Object.keys(dict.activity.actions).sort()).toEqual([...ACTIVITY_ACTIONS].sort());
      const kinds = Object.values(ACTIVITY_AREAS).flat() as string[];
      for (const a of ACTIVITY_ACTIONS) expect(kinds, a).toContain(a.split(".")[0]);
      expect(Object.keys(dict.activity.areas).sort()).toEqual(Object.keys(ACTIVITY_AREAS).sort());
    });

    it(`${locale}: says whose, how much and from what to what`, async () => {
      const row = (await listActivity(fx.db, manager, miami, DAY)).rows[1];
      const facts = activityFacts(row, dict, locale).join(" | ");
      expect(facts).toContain("سلمى أحمد");
      expect(facts).toContain("M-000001");
      expect(facts).toContain("250");
      expect(facts).toContain("7");
      const changed = { ...row, action: "attendance.change", details: { from: "absent", to: "present" } };
      expect(activityFacts(changed, dict, locale).join()).toContain(dict.client.attendance.status.absent);
      const fee = { ...row, action: "enrollment.fee", details: { from: null, to: 5000 } };
      expect(activityFacts(fee, dict, locale).join()).toContain(dict.activity.facts.groupFee);
      expect(activityTitle("something.new", dict)).toBe("something.new");
    });
  }

  it("links to what still has a page", () => {
    expect(activityHref({ action: "payment.collect", entity: "student", entityId: "x" })).toBe("/admin/students/x");
    expect(activityHref({ action: "campaign.delete", entity: "campaign", entityId: "x" })).toBeNull();
    expect(activityHref({ action: "room.create", entity: "room", entityId: "x" })).toBeNull();
  });
});

describe("recordActivity", () => {
  it("still writes a row", async () => {
    await recordActivity(fx.db, { actor: owner, centerId: fx.miamiId, action: "exam.create", entity: "exam", entityId: null });
    const today = await listActivity(fx.db, owner, miami, { from: "2020-01-01", to: "2099-01-01", area: "exams" });
    expect(today.rows.map((r) => r.action)).toEqual(["exam.create"]);
  });
});
