import { and, asc, eq } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import {
  activityLog,
  centers,
  charges,
  enrollments,
  groupPauses,
  groups,
  paymentAllocations,
  payments,
  students,
  termCleanups,
} from "@/db/schema";
import type { Actor } from "@/server/actor";
import { readLedger } from "@/server/payments/ledger";
import { ensureMonthlyCharges, forgiveNeverRan, NEVER_RAN_REASON, runMonthlyCharges } from "@/server/payments/monthly";
import type { CenterScope } from "@/server/scope";
import { endEnrollment, enrollStudent } from "@/server/students/enrollments";
import { registerStudent, setStudentActive } from "@/server/students/students";
import { createFixture, makeActor, makeBatch, makeGroup, makeStudent, type Fixture } from "../../helpers/fixtures";
import { testScope } from "../../helpers/scope";
import { closeTestDb } from "../../helpers/test-db";

// Monthly fees (spec §5.4): who is charged for a month, credit paying them as they are
// created, and the hooks on enrolment.

let fx: Fixture;
let editor: Actor;
let owner: Actor;
let miami: CenterScope;

/** 2026-12-14 10:00 in Cairo. */
const NOW = new Date("2026-12-14T08:00:00Z");
const PERIOD = "2026-12";

beforeAll(async () => {
  fx = await createFixture();
  owner = await makeActor(fx, { role: "owner", username: "owner1" });
  editor = await makeActor(fx, {
    role: "staff",
    center: "miami",
    username: "meditor",
    permissions: ["students.view", "students.edit"],
  });
  miami = await testScope(fx, fx.miamiId);
});
afterAll(async () => {
  await closeTestDb(fx.db);
});
afterEach(() => {
  vi.useRealTimers();
});

let receiptNo = 0;

type Setup = {
  start?: string;
  end?: string | null;
  override?: number | null;
  groupFee?: number;
  groupActive?: boolean;
  studentStatus?: "active" | "inactive";
  deleted?: boolean;
  hidden?: boolean;
  pause?: { from: string; to: string };
  branch?: "miami" | "seouf";
};

/** One student with one enrolment, shaped by `o`; rows inserted directly. */
async function setup(o: Setup = {}) {
  const branch = o.branch ?? "miami";
  const centerId = branch === "miami" ? fx.miamiId : fx.seoufId;
  const group = await makeGroup(fx, branch, { monthlyFee: o.groupFee, active: o.groupActive });
  const s = await makeStudent(fx, branch);
  const [e] = await fx.db
    .insert(enrollments)
    .values({
      centerId,
      studentId: s.id,
      groupId: group.id,
      startDate: o.start ?? "2026-11-01",
      endDate: o.end ?? null,
      monthlyFeeOverride: o.override ?? null,
    })
    .returning();
  if (o.studentStatus || o.deleted) {
    await fx.db
      .update(students)
      .set({ status: o.studentStatus ?? "active", deletedAt: o.deleted ? new Date() : null })
      .where(eq(students.id, s.id));
  }
  if (o.hidden) {
    const [cleanup] = await fx.db
      .insert(termCleanups)
      .values({ centerId, purgeAfter: new Date(Date.now() + 7 * 864e5) })
      .returning();
    await fx.db.update(students).set({ cleanupId: cleanup.id }).where(eq(students.id, s.id));
  }
  if (o.pause) {
    await fx.db
      .insert(groupPauses)
      .values({ centerId, groupId: group.id, fromMonth: o.pause.from, toMonth: o.pause.to });
  }
  return { studentId: s.id, code: s.code, enrollmentId: e.id, groupId: group.id, centerId };
}

function ensure(opts: Parameters<typeof ensureMonthlyCharges>[1]) {
  return fx.db.transaction((tx) => ensureMonthlyCharges(tx, opts));
}

async function chargesOf(studentId: string) {
  return fx.db.select().from(charges).where(eq(charges.studentId, studentId)).orderBy(asc(charges.dueDate));
}

async function autoWaives(studentId: string) {
  return fx.db
    .select()
    .from(activityLog)
    .where(and(eq(activityLog.action, "charge.autoWaive"), eq(activityLog.entityId, studentId)));
}

describe("ensureMonthlyCharges eligibility (period 2026-12)", () => {
  it("an open enrolment gets one charge of the group fee, due 2026-12-01", async () => {
    const s = await setup();
    expect(await ensure({ period: PERIOD, studentId: s.studentId })).toEqual({ created: 1 });
    const rows = await chargesOf(s.studentId);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      centerId: fx.miamiId,
      kind: "monthly",
      enrollmentId: s.enrollmentId,
      period: "2026-12",
      requirementId: null,
      amount: 20000,
      dueDate: "2026-12-01",
      waivedAt: null,
      createdBy: null,
    });
  });

  it("an override of 30 pounds charges 3000", async () => {
    const s = await setup({ override: 3000 });
    await ensure({ period: PERIOD, studentId: s.studentId });
    expect((await chargesOf(s.studentId)).map((c) => c.amount)).toEqual([3000]);
  });

  it("an override of 0 charges nothing", async () => {
    const s = await setup({ override: 0 });
    expect(await ensure({ period: PERIOD, studentId: s.studentId })).toEqual({ created: 0 });
    expect(await chargesOf(s.studentId)).toEqual([]);
  });

  it("a group fee of 0 charges nothing", async () => {
    const s = await setup({ groupFee: 0 });
    expect(await ensure({ period: PERIOD, studentId: s.studentId })).toEqual({ created: 0 });
  });

  it("ended 2026-12-01 charges nothing (end date exclusive)", async () => {
    const s = await setup({ end: "2026-12-01" });
    expect(await ensure({ period: PERIOD, studentId: s.studentId })).toEqual({ created: 0 });
  });

  it("ended 2026-12-02 is charged", async () => {
    const s = await setup({ end: "2026-12-02" });
    expect(await ensure({ period: PERIOD, studentId: s.studentId })).toEqual({ created: 1 });
  });

  it("starting 2026-12-31 is charged", async () => {
    const s = await setup({ start: "2026-12-31" });
    expect(await ensure({ period: PERIOD, studentId: s.studentId })).toEqual({ created: 1 });
  });

  it("starting 2027-01-01 charges nothing", async () => {
    const s = await setup({ start: "2027-01-01" });
    expect(await ensure({ period: PERIOD, studentId: s.studentId })).toEqual({ created: 0 });
  });

  it("a group paused 2026-11..2026-12 charges nothing; the month after the pause is charged", async () => {
    const s = await setup({ pause: { from: "2026-11", to: "2026-12" } });
    expect(await ensure({ period: PERIOD, studentId: s.studentId })).toEqual({ created: 0 });
    expect(await ensure({ period: "2027-01", studentId: s.studentId })).toEqual({ created: 1 });
  });

  it("an inactive group charges nothing", async () => {
    const s = await setup({ groupActive: false });
    expect(await ensure({ period: PERIOD, studentId: s.studentId })).toEqual({ created: 0 });
  });

  it("an inactive student charges nothing", async () => {
    const s = await setup({ studentStatus: "inactive" });
    expect(await ensure({ period: PERIOD, studentId: s.studentId })).toEqual({ created: 0 });
  });

  it("a deleted student charges nothing", async () => {
    const s = await setup({ deleted: true });
    expect(await ensure({ period: PERIOD, studentId: s.studentId })).toEqual({ created: 0 });
  });

  it("a student hidden by a clean-up charges nothing", async () => {
    const s = await setup({ hidden: true });
    expect(await ensure({ period: PERIOD, studentId: s.studentId })).toEqual({ created: 0 });
  });

  it("an empty enrolment (ended on its start date) is never charged, even for the month it starts in", async () => {
    const s = await setup({ start: "2026-12-10", end: "2026-12-10" });
    expect(await ensure({ period: PERIOD, studentId: s.studentId })).toEqual({ created: 0 });
  });

  it("a second run creates nothing; filters keep to their branch, student and enrolment", async () => {
    const s = await setup();
    const other = await setup();
    expect(await ensure({ period: PERIOD, centerId: fx.seoufId, studentId: s.studentId })).toEqual({ created: 0 });
    expect(await ensure({ period: PERIOD, studentId: s.studentId, enrollmentId: other.enrollmentId })).toEqual({
      created: 0,
    });
    expect(await ensure({ period: PERIOD, centerId: fx.miamiId, enrollmentId: s.enrollmentId })).toEqual({ created: 1 });
    expect(await ensure({ period: PERIOD, studentId: s.studentId })).toEqual({ created: 0 });
    expect(await chargesOf(s.studentId)).toHaveLength(1);
    expect(await chargesOf(other.studentId)).toEqual([]);
  });
});

describe("credit paid ahead", () => {
  it("three months paid ahead: each new month's fee is paid from credit the moment it is created", async () => {
    const s = await setup({ start: "2026-12-01" });
    await fx.db.insert(payments).values({
      centerId: s.centerId,
      studentId: s.studentId,
      receiptNo: ++receiptNo,
      amount: 3 * 20000,
      owesAfter: 0,
      creditAfter: 3 * 20000,
    });

    const months: [string, string, number][] = [
      ["2026-12", "2026-12-14", 40000],
      ["2027-01", "2027-01-14", 20000],
      ["2027-02", "2027-02-14", 0],
    ];
    for (const [period, today, credit] of months) {
      expect(await ensure({ period, studentId: s.studentId })).toEqual({ created: 1 });
      const ledger = await readLedger(fx.db, s.centerId, s.studentId, today);
      expect(ledger.charges.at(-1)).toMatchObject({ label: { period }, status: "paid", remaining: 0 });
      expect(ledger).toMatchObject({ credit, dueNow: 0, owes: 0 });
    }
    const ledger = await readLedger(fx.db, s.centerId, s.studentId, "2027-02-14");
    expect(ledger.charges.map((c) => c.status)).toEqual(["paid", "paid", "paid"]);
  });
});

describe("enrolment hooks", () => {
  it("enrollStudent today (Cairo 2026-12-14) creates the December charge; a later start charges nothing yet", async () => {
    const group = await makeGroup(fx, "miami");
    const s = await makeStudent(fx, "miami");
    await enrollStudent(fx.db, editor, miami, s.id, { groupId: group.id }, NOW);
    const rows = await chargesOf(s.id);
    expect(rows.map((c) => [c.period, c.amount, c.dueDate])).toEqual([["2026-12", 20000, "2026-12-01"]]);

    const later = await makeGroup(fx, "miami");
    await enrollStudent(fx.db, editor, miami, s.id, { groupId: later.id, startDate: "2027-01-05" }, NOW);
    expect(await chargesOf(s.id)).toHaveLength(1);
  });

  it("enrollStudent pays the new fee from credit the student already has", async () => {
    const group = await makeGroup(fx, "miami");
    const s = await makeStudent(fx, "miami");
    await fx.db.insert(payments).values({
      centerId: fx.miamiId,
      studentId: s.id,
      receiptNo: ++receiptNo,
      amount: 25000,
      owesAfter: 0,
      creditAfter: 25000,
    });
    await enrollStudent(fx.db, editor, miami, s.id, { groupId: group.id }, NOW);
    expect(await readLedger(fx.db, fx.miamiId, s.id, "2026-12-14")).toMatchObject({ credit: 5000, owes: 0 });
  });

  it("endEnrollment with end = start forgives the month's fee with one charge.autoWaive activity", async () => {
    const group = await makeGroup(fx, "miami");
    const s = await makeStudent(fx, "miami");
    const { id } = await enrollStudent(fx.db, editor, miami, s.id, { groupId: group.id }, NOW);
    await endEnrollment(fx.db, editor, miami, id, { endDate: "2026-12-14" }, NOW);

    const [c] = await chargesOf(s.id);
    expect(c.waivedAt).not.toBeNull();
    expect(c).toMatchObject({ waivedBy: editor.userId, waiveReason: NEVER_RAN_REASON });
    expect(NEVER_RAN_REASON).toBe("الاشتراك اتلغى قبل ما يبدأ");
    const log = await autoWaives(s.id);
    expect(log).toHaveLength(1);
    expect(log[0]).toMatchObject({ centerId: fx.miamiId, userId: editor.userId, entity: "student" });
    expect(log[0].details).toMatchObject({
      code: s.code,
      chargeId: c.id,
      groupId: group.id,
      period: "2026-12",
      amount: 20000,
      reason: NEVER_RAN_REASON,
    });
    expect(await readLedger(fx.db, fx.miamiId, s.id, "2026-12-14")).toMatchObject({ dueNow: 0, owes: 0 });
  });

  it("endEnrollment with end = start leaves a fee with money paid unwaived", async () => {
    const group = await makeGroup(fx, "miami");
    const s = await makeStudent(fx, "miami");
    const { id } = await enrollStudent(fx.db, editor, miami, s.id, { groupId: group.id }, NOW);
    const [c] = await chargesOf(s.id);
    const [p] = await fx.db
      .insert(payments)
      .values({ centerId: fx.miamiId, studentId: s.id, receiptNo: ++receiptNo, amount: 2000, owesAfter: 18000, creditAfter: 0 })
      .returning();
    await fx.db.insert(paymentAllocations).values({ centerId: fx.miamiId, paymentId: p.id, chargeId: c.id, amount: 2000 });

    await endEnrollment(fx.db, editor, miami, id, { endDate: "2026-12-14" }, NOW);
    const [after] = await chargesOf(s.id);
    expect(after.waivedAt).toBeNull();
    expect(await autoWaives(s.id)).toEqual([]);
    expect(await readLedger(fx.db, fx.miamiId, s.id, "2026-12-14")).toMatchObject({ owes: 18000 });
  });

  it("endEnrollment after the start forgives nothing", async () => {
    const group = await makeGroup(fx, "miami");
    const s = await makeStudent(fx, "miami");
    const { id } = await enrollStudent(fx.db, editor, miami, s.id, { groupId: group.id, startDate: "2026-12-01" }, NOW);
    await endEnrollment(fx.db, editor, miami, id, {}, NOW);
    const [c] = await chargesOf(s.id);
    expect(c.waivedAt).toBeNull();
    expect(await autoWaives(s.id)).toEqual([]);
  });

  it("deactivating a student enrolled today forgives the never-ran enrolment's fee", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(NOW);
    const group = await makeGroup(fx, "miami");
    const s = await makeStudent(fx, "miami");
    await enrollStudent(fx.db, editor, miami, s.id, { groupId: group.id }, NOW);
    await setStudentActive(fx.db, editor, miami, s.id, false);
    const [c] = await chargesOf(s.id);
    expect(c).toMatchObject({ waivedBy: editor.userId, waiveReason: NEVER_RAN_REASON });
    expect(await autoWaives(s.id)).toHaveLength(1);
  });

  it("registering a student with groups charges the current month", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(NOW);
    const group = await makeGroup(fx, "miami");
    const [code] = (await makeBatch(fx, "miami", 1)).codes;
    const [level] = await fx.db.select({ levelId: groups.levelId }).from(groups).where(eq(groups.id, group.id));
    const { id } = await registerStudent(fx.db, owner, miami, {
      code,
      fullName: "طالب جديد",
      levelId: level.levelId,
      parent: { mode: "new", name: "ولي أمر جديد", phone: "01133334444" },
      groups: [{ groupId: group.id, monthlyFeeOverride: 15000 }],
    });
    expect((await chargesOf(id)).map((c) => [c.period, c.amount])).toEqual([["2026-12", 15000]]);
  });

  it("forgiveNeverRan waives only that enrolment's unpaid charges and returns how many", async () => {
    const s = await setup({ start: "2026-12-01" });
    await ensure({ period: PERIOD, studentId: s.studentId });
    await ensure({ period: "2027-01", studentId: s.studentId });
    const n = await fx.db.transaction((tx) => forgiveNeverRan(tx, s.centerId, s.enrollmentId, editor.userId));
    expect(n).toBe(2);
    expect(await autoWaives(s.studentId)).toHaveLength(2);
    // Already waived: nothing more.
    expect(await fx.db.transaction((tx) => forgiveNeverRan(tx, s.centerId, s.enrollmentId, editor.userId))).toBe(0);
    // Another branch's id finds nothing.
    expect(await fx.db.transaction((tx) => forgiveNeverRan(tx, fx.seoufId, s.enrollmentId, editor.userId))).toBe(0);
  });
});

describe("future enrolments that never ran", () => {
  it("enrolled on 2026-12-14 from 2027-01-15 and ended with no date (end = start): January is never charged", async () => {
    const group = await makeGroup(fx, "miami");
    const s = await makeStudent(fx, "miami");
    const { id } = await enrollStudent(fx.db, editor, miami, s.id, { groupId: group.id, startDate: "2027-01-15" }, NOW);
    await endEnrollment(fx.db, editor, miami, id, {}, NOW);
    const [e] = await fx.db.select().from(enrollments).where(eq(enrollments.id, id));
    expect([e.startDate, e.endDate]).toEqual(["2027-01-15", "2027-01-15"]);
    expect(await ensure({ period: "2027-01", studentId: s.id })).toEqual({ created: 0 });
    expect(await chargesOf(s.id)).toEqual([]);
  });

  it("a deactivated-then-reactivated student's future enrolment, ended on its start date, is never charged", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(NOW);
    const group = await makeGroup(fx, "miami");
    const s = await makeStudent(fx, "miami");
    await enrollStudent(fx.db, editor, miami, s.id, { groupId: group.id, startDate: "2027-01-15" }, NOW);
    await setStudentActive(fx.db, editor, miami, s.id, false);
    await setStudentActive(fx.db, editor, miami, s.id, true);
    expect(await ensure({ period: "2027-01", studentId: s.id })).toEqual({ created: 0 });
    expect(await chargesOf(s.id)).toEqual([]);
  });
});

describe("runMonthlyCharges", () => {
  it("charges every branch for the current Cairo month, and a second run creates nothing", async () => {
    const m = await setup({ start: "2026-12-01" });
    const sf = await setup({ start: "2026-12-01", branch: "seouf" });
    // 2026-12-31 23:30 UTC is already January in Cairo.
    const result = await runMonthlyCharges(fx.db, new Date("2026-12-31T23:30:00Z"));
    expect(result.created).toBeGreaterThanOrEqual(2);
    expect((await chargesOf(m.studentId)).map((c) => c.period)).toEqual(["2027-01"]);
    expect((await chargesOf(sf.studentId)).map((c) => c.period)).toEqual(["2027-01"]);
    expect(await runMonthlyCharges(fx.db, new Date("2027-01-01T10:00:00Z"))).toEqual({ created: 0 });
  });

  it("skips inactive branches", async () => {
    const m = await setup({ start: "2026-12-01" });
    const sf = await setup({ start: "2026-12-01", branch: "seouf" });
    await fx.db.update(centers).set({ active: false }).where(eq(centers.id, fx.seoufId));
    try {
      await runMonthlyCharges(fx.db, new Date("2027-02-01T10:00:00Z"));
      expect((await chargesOf(m.studentId)).map((c) => c.period)).toEqual(["2027-02"]);
      expect(await chargesOf(sf.studentId)).toEqual([]);
    } finally {
      await fx.db.update(centers).set({ active: true }).where(eq(centers.id, fx.seoufId));
    }
    await runMonthlyCharges(fx.db, new Date("2027-02-01T10:00:00Z"));
    expect((await chargesOf(sf.studentId)).map((c) => c.period)).toEqual(["2027-02"]);
  });
});
