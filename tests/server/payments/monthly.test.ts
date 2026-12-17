import type { PGlite } from "@electric-sql/pglite";
import { and, asc, eq, isNull, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import * as schema from "@/db/schema";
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
import type { Db } from "@/db/types";
import type { Actor } from "@/server/actor";
import { collectContext, collectPayment } from "@/server/payments/collect";
import { refundCredit, voidPayment, waiveCharge } from "@/server/payments/fixes";
import { readLedger } from "@/server/payments/ledger";
import {
  CHANGED_GROUP_REASON,
  ensureMonthlyCharges,
  forgiveEnded,
  LEFT_BEFORE_REASON,
  NEVER_RAN_REASON,
  runMonthlyCharges,
} from "@/server/payments/monthly";
import { getReceipt } from "@/server/payments/receipts";
import { studentMoney } from "@/server/payments/student-money";
import type { CenterScope } from "@/server/scope";
import { endEnrollment, enrollStudent } from "@/server/students/enrollments";
import { deleteStudent, registerStudent, setStudentActive } from "@/server/students/students";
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

// Far above the numbers real collects take here.
let receiptNo = 900_000;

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

  it("a second run creates nothing; filters keep to their branch and students", async () => {
    const s = await setup();
    const other = await setup();
    expect(await ensure({ period: PERIOD, centerId: fx.seoufId, studentId: s.studentId })).toEqual({ created: 0 });
    expect(await ensure({ period: PERIOD, centerId: fx.miamiId, studentIds: [s.studentId] })).toEqual({ created: 1 });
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
    await fx.db.insert(paymentAllocations).values({ centerId: fx.miamiId, paymentId: p.id, chargeId: c.id, amount: 2000, onReceipt: true });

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

  it("forgiveEnded waives only those enrolments' unpaid charges, once, and only in their branch", async () => {
    const s = await setup({ start: "2026-12-01" });
    await ensure({ period: PERIOD, studentId: s.studentId });
    await ensure({ period: "2027-01", studentId: s.studentId });
    const forgive = (centerId: string) =>
      fx.db.transaction((tx) => forgiveEnded(tx, centerId, s.studentId, [s.enrollmentId], editor.userId));
    // Still open: everything is owed.
    expect(await forgive(s.centerId)).toBe(0);
    await fx.db.update(enrollments).set({ endDate: "2026-12-01" }).where(eq(enrollments.id, s.enrollmentId));
    // Another branch's id finds nothing.
    expect(await forgive(fx.seoufId)).toBe(0);
    expect(await forgive(s.centerId)).toBe(2);
    expect(await autoWaives(s.studentId)).toHaveLength(2);
    // Already waived: nothing more.
    expect(await forgive(s.centerId)).toBe(0);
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

/** `fx.db` with every statement written down, lower case and on one line. */
function spied() {
  const statements: string[] = [];
  const { $client } = fx.db as unknown as { $client: PGlite };
  const logger = { logQuery: (q: string) => void statements.push(q.toLowerCase().replace(/\s+/g, " ")) };
  return { db: drizzle($client, { schema, logger }) as unknown as Db, statements };
}

/** Takes `amount` at the desk. */
const collect = (studentId: string, amount: number, now = NOW) =>
  collectPayment(fx.db, owner, miami, { studentId, amount }, now);

const enrol = (studentId: string, groupId: string, now = NOW) =>
  enrollStudent(fx.db, editor, miami, studentId, { groupId }, now);

const ledgerAt = (studentId: string, today = "2026-12-14") => readLedger(fx.db, fx.miamiId, studentId, today);

describe("the branch's first billed month (ruling 23)", () => {
  const billFrom = (feesFrom: string | null) =>
    fx.db.update(centers).set({ feesFrom }).where(eq(centers.id, fx.miamiId));
  afterEach(async () => {
    await billFrom(null);
  });

  it("no monthly charge for an earlier month; the first billed month and later ones are charged", async () => {
    const s = await setup();
    await billFrom("2027-01");
    expect(await ensure({ period: "2026-12", studentId: s.studentId })).toEqual({ created: 0 });
    expect(await ensure({ period: "2027-01", studentId: s.studentId })).toEqual({ created: 1 });
    expect(await ensure({ period: "2027-02", studentId: s.studentId })).toEqual({ created: 1 });
    await billFrom("2026-12");
    expect(await ensure({ period: "2026-12", studentId: s.studentId })).toEqual({ created: 1 });
  });

  it("the nightly job, the profile, the collect screen and enrolment all obey it; another branch doesn't", async () => {
    const s = await setup();
    const other = await setup({ branch: "seouf" });
    await billFrom("2027-01");
    await runMonthlyCharges(fx.db, NOW);
    expect((await studentMoney(fx.db, owner, miami, s.studentId, NOW)).ledger.charges).toEqual([]);
    const ctx = await collectContext(fx.db, owner, miami, s.studentId, NOW);
    // Paying ahead still offers a month's fees.
    expect(ctx).toMatchObject({ ledger: { charges: [], owes: 0 }, thisMonthRemaining: 0, monthlyFees: 20000 });
    const g = await makeGroup(fx, "miami");
    await enrol(s.studentId, g.id);
    expect(await chargesOf(s.studentId)).toEqual([]);
    expect((await chargesOf(other.studentId)).map((c) => c.period)).toEqual(["2026-12"]);
  });

  it("money taken before it is credit, and pays the first billed month", async () => {
    const s = await setup();
    await billFrom("2027-01");
    await collectContext(fx.db, owner, miami, s.studentId, NOW);
    await collect(s.studentId, 20000);
    expect(await ledgerAt(s.studentId)).toMatchObject({ credit: 20000, charges: [] });
    await runMonthlyCharges(fx.db, new Date("2027-01-01T00:30:00Z"));
    const ledger = await ledgerAt(s.studentId, "2027-01-01");
    expect(ledger.charges.map((c) => [c.label.period, c.status])).toEqual([["2027-01", "paid"]]);
    expect(ledger).toMatchObject({ credit: 0, owes: 0 });
  });
});

describe("one monthly fee per student, group and month (rulings 24 and 30)", () => {
  it("paid, deactivated, reactivated and enrolled again: no second December fee, January once", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-01T08:00:00Z"));
    const g = await makeGroup(fx, "miami");
    const s = await makeStudent(fx, "miami");
    await enrol(s.id, g.id, new Date());
    await collect(s.id, 20000, new Date());
    vi.setSystemTime(NOW);
    await setStudentActive(fx.db, editor, miami, s.id, false);
    await setStudentActive(fx.db, editor, miami, s.id, true);
    await enrol(s.id, g.id);
    await ensure({ period: PERIOD, centerId: fx.miamiId });
    expect((await chargesOf(s.id)).map((c) => c.period)).toEqual(["2026-12"]);
    expect(await ledgerAt(s.id)).toMatchObject({ credit: 0, owes: 0 });
    expect(await ensure({ period: "2027-01", studentId: s.id })).toEqual({ created: 1 });
  });

  it("another group is still charged in full", async () => {
    const s = await setup({ start: "2026-12-01", end: "2026-12-10" });
    await ensure({ period: PERIOD, studentId: s.studentId });
    const g = await makeGroup(fx, "miami");
    await enrol(s.studentId, g.id);
    expect(await chargesOf(s.studentId)).toHaveLength(2);
  });

  it("a fee forgiven by itself (the enrolment never ran) doesn't block the new enrolment's", async () => {
    const g = await makeGroup(fx, "miami");
    const s = await makeStudent(fx, "miami");
    const { id } = await enrol(s.id, g.id);
    await endEnrollment(fx.db, editor, miami, id, {}, NOW);
    const again = await enrol(s.id, g.id);
    const rows = await chargesOf(s.id);
    expect(rows).toHaveLength(2);
    expect(rows.find((c) => c.enrollmentId === again.id)!.waivedAt).toBeNull();
    expect(await ledgerAt(s.id)).toMatchObject({ owes: 20000 });
  });

  it("two enrolments of one group in one run: one fee, the earlier one's, also after staff forgave it", async () => {
    const s = await setup({ start: "2026-12-01", end: "2026-12-05", override: 15000 });
    await fx.db
      .insert(enrollments)
      .values({ centerId: s.centerId, studentId: s.studentId, groupId: s.groupId, startDate: "2026-12-10" });
    expect(await ensure({ period: PERIOD, centerId: fx.miamiId, studentId: s.studentId })).toEqual({ created: 1 });
    const [c] = await chargesOf(s.studentId);
    expect(c).toMatchObject({ enrollmentId: s.enrollmentId, amount: 15000 });
    expect(await ensure({ period: PERIOD, studentId: s.studentId })).toEqual({ created: 0 });

    await waiveCharge(fx.db, owner, miami, c.id, "غلط", NOW);
    expect(await ensure({ period: PERIOD, studentId: s.studentId })).toEqual({ created: 0 });
    // January is the second one's.
    expect(await ensure({ period: "2027-01", studentId: s.studentId })).toEqual({ created: 1 });
  });

  const day = (d: string) => new Date(`${d}T09:00:00Z`);
  const joins: [string, (studentId: string) => Promise<unknown>][] = [
    ["the join itself", async () => {}],
    ["the nightly job", () => runMonthlyCharges(fx.db, day("2026-12-16"))],
    ["the profile", (id) => studentMoney(fx.db, owner, miami, id, day("2026-12-16"))],
    ["the collect screen", (id) => collectContext(fx.db, owner, miami, id, day("2026-12-16"))],
  ];
  for (const [name, run] of joins) {
    it(`left and came back after staff forgave the fee: not charged again by ${name}`, async () => {
      const g = await makeGroup(fx, "miami");
      const s = await makeStudent(fx, "miami");
      const first = await enrol(s.id, g.id, day("2026-12-01"));
      const [c] = await chargesOf(s.id);
      // Forgiven before leaving: the join is the first to look again. Otherwise after the return.
      const before = name === "the join itself";
      if (before) await waiveCharge(fx.db, owner, miami, c.id, "سماح", NOW);
      await endEnrollment(fx.db, editor, miami, first.id, {}, day("2026-12-10"));
      await enrol(s.id, g.id, day("2026-12-15"));
      if (!before) await waiveCharge(fx.db, owner, miami, c.id, "سماح", NOW);
      await run(s.id);
      expect((await chargesOf(s.id)).map((x) => x.id)).toEqual([c.id]);
      expect(await ledgerAt(s.id)).toMatchObject({ owes: 0 });
      expect(await ensure({ period: "2027-01", studentId: s.id })).toEqual({ created: 1 });
    });
  }

  it("forgiven by hand on an enrolment that then never ran, or ended on the 1st: the next one is charged", async () => {
    const g = await makeGroup(fx, "miami");
    const a = await makeStudent(fx, "miami");
    const mistake = await enrol(a.id, g.id);
    await waiveCharge(fx.db, owner, miami, (await chargesOf(a.id))[0].id, "غلط", NOW);
    await endEnrollment(fx.db, editor, miami, mistake.id, {}, NOW);
    await enrol(a.id, g.id);
    expect(await ledgerAt(a.id)).toMatchObject({ owes: 20000 });

    const b = await makeStudent(fx, "miami");
    const december = await enrol(b.id, g.id, day("2026-12-01"));
    await ensure({ period: "2027-01", studentId: b.id });
    const january = (await chargesOf(b.id)).find((c) => c.period === "2027-01")!;
    await waiveCharge(fx.db, owner, miami, january.id, "سماح", day("2027-01-01"));
    await endEnrollment(fx.db, editor, miami, december.id, {}, day("2027-01-01"));
    await enrol(b.id, g.id, day("2027-01-05"));
    expect((await chargesOf(b.id)).filter((c) => c.period === "2027-01" && c.waivedAt === null)).toHaveLength(1);
  });
});

describe("credit spent on a mistaken enrolment comes back (ruling 25)", () => {
  /** A student who paid ahead, enrolled by mistake: the credit paid the fee at once. */
  async function mistaken(paid = 20000) {
    const s = await makeStudent(fx, "miami");
    const receipt = await collect(s.id, paid);
    const g = await makeGroup(fx, "miami");
    const { id } = await enrol(s.id, g.id);
    return { studentId: s.id, receipt, enrollmentId: id };
  }
  const leave = (enrollmentId: string) => endEnrollment(fx.db, editor, miami, enrollmentId, {}, NOW);

  it("removed the same day: the fee is forgiven, the credit is back, and the log says so", async () => {
    const m = await mistaken();
    expect(await ledgerAt(m.studentId)).toMatchObject({ credit: 0, owes: 0 });
    await leave(m.enrollmentId);
    const ledger = await ledgerAt(m.studentId);
    expect(ledger).toMatchObject({ credit: 20000, owes: 0 });
    expect(ledger.charges.map((c) => [c.status, c.paid])).toEqual([["waived", 0]]);
    const log = await autoWaives(m.studentId);
    expect(log).toHaveLength(1);
    expect(log[0].details).toMatchObject({ amount: 20000, creditReturned: 20000, reason: NEVER_RAN_REASON });
    // The right group: the same credit pays it.
    const right = await makeGroup(fx, "miami");
    await enrol(m.studentId, right.id);
    expect(await ledgerAt(m.studentId)).toMatchObject({ credit: 0, owes: 0 });
  });

  it("the credit goes to the student's other open fees", async () => {
    const m = await mistaken(30000); // 100 pounds of credit left
    const other = await makeGroup(fx, "miami");
    await enrol(m.studentId, other.id); // 100 of its 200 paid from credit
    expect(await ledgerAt(m.studentId)).toMatchObject({ credit: 0, owes: 10000 });
    await leave(m.enrollmentId);
    expect(await ledgerAt(m.studentId)).toMatchObject({ credit: 10000, owes: 0 });
  });

  it("deactivating and deleting do the same, for every enrolment at once", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(NOW);
    for (const stop of [
      (id: string) => setStudentActive(fx.db, owner, miami, id, false),
      (id: string) => deleteStudent(fx.db, owner, miami, id),
    ]) {
      const m = await mistaken(30000);
      await enrol(m.studentId, (await makeGroup(fx, "miami")).id);
      await stop(m.studentId);
      const ledger = await ledgerAt(m.studentId);
      expect(ledger).toMatchObject({ credit: 30000, owes: 0 });
      expect(ledger.charges.map((c) => c.status)).toEqual(["waived", "waived"]);
    }
  });

  it("the receipt prints the same, and can still be cancelled: nothing is left owed or held", async () => {
    const m = await mistaken();
    const before = await getReceipt(fx.db, owner, miami, m.receipt.paymentId);
    await leave(m.enrollmentId);
    expect(await getReceipt(fx.db, owner, miami, m.receipt.paymentId)).toEqual(before);
    await voidPayment(fx.db, owner, miami, m.receipt.paymentId, "غلط", NOW);
    expect(await ledgerAt(m.studentId)).toMatchObject({ credit: 0, owes: 0 });
  });

  it("the credit refunded after it came back: the receipt can't be cancelled any more", async () => {
    const m = await mistaken();
    await leave(m.enrollmentId);
    await refundCredit(fx.db, owner, miami, m.studentId, 20000, "ساب السنتر", NOW);
    await expect(voidPayment(fx.db, owner, miami, m.receipt.paymentId, "غلط", NOW)).rejects.toMatchObject({
      payload: { code: "refunded" },
    });
    expect(await ledgerAt(m.studentId)).toMatchObject({ credit: 0, owes: 0 });
  });

  it("money from a receipt on the fee: it is left for a person, its credit part too", async () => {
    const s = await makeStudent(fx, "miami");
    await collect(s.id, 5000);
    const { id } = await enrol(s.id, (await makeGroup(fx, "miami")).id); // 50 from credit
    await collect(s.id, 15000); // 150 on a receipt
    const [c] = await chargesOf(s.id);
    const rows = () =>
      fx.db.select().from(paymentAllocations).where(eq(paymentAllocations.chargeId, c.id)).orderBy(asc(paymentAllocations.id));
    const before = await rows();
    expect(before.map((r) => r.onReceipt).sort()).toEqual([false, true]);
    await leave(id);
    expect(await rows()).toEqual(before);
    expect((await ledgerAt(s.id)).charges.map((x) => [x.status, x.paid])).toEqual([["paid", 20000]]);
    expect(await autoWaives(s.id)).toEqual([]);
  });
});

describe("leaving on or before a month's 1st (ruling 26)", () => {
  /** 2027-01-01 00:30 in Cairo: the nightly job; and 11:00 the same day, when they leave. */
  const JOB = new Date("2026-12-31T22:30:00Z");
  const LEAVE = new Date("2027-01-01T09:00:00Z");

  async function charged(paidAhead = 0) {
    const s = await setup({ start: "2026-12-01" });
    await ensure({ period: PERIOD, studentId: s.studentId });
    await collect(s.studentId, 20000 + paidAhead);
    await runMonthlyCharges(fx.db, JOB);
    expect((await chargesOf(s.studentId)).map((c) => c.period)).toEqual(["2026-12", "2027-01"]);
    return s;
  }

  it("ended on 1 January after the job ran: January is forgiven with its own reason, December stays", async () => {
    const s = await charged();
    await endEnrollment(fx.db, editor, miami, s.enrollmentId, {}, LEAVE);
    const [dec, jan] = await chargesOf(s.studentId);
    expect(dec.waivedAt).toBeNull();
    expect(jan).toMatchObject({ waivedBy: editor.userId, waiveReason: LEFT_BEFORE_REASON });
    expect(LEFT_BEFORE_REASON).toBeTruthy();
    expect(LEFT_BEFORE_REASON).not.toBe(NEVER_RAN_REASON);
    expect((await autoWaives(s.studentId)).map((l) => l.details)).toMatchObject([
      { period: "2027-01", amount: 20000, creditReturned: 0, reason: LEFT_BEFORE_REASON },
    ]);
    expect(await ledgerAt(s.studentId, "2027-01-01")).toMatchObject({ owes: 0, credit: 0 });
    // The next night changes nothing.
    expect(await ensure({ period: "2027-01", studentId: s.studentId })).toEqual({ created: 0 });
  });

  it("January paid from credit: the credit comes back", async () => {
    const s = await charged(20000);
    await endEnrollment(fx.db, editor, miami, s.enrollmentId, {}, LEAVE);
    expect(await ledgerAt(s.studentId, "2027-01-01")).toMatchObject({ owes: 0, credit: 20000 });
  });

  it("deactivated on 1 January: the same", async () => {
    const s = await charged();
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(LEAVE);
    await setStudentActive(fx.db, editor, miami, s.studentId, false);
    expect((await chargesOf(s.studentId)).map((c) => c.waiveReason)).toEqual([null, LEFT_BEFORE_REASON]);
  });

  it("partly paid from a receipt: left for a person; ended on the 2nd: owed", async () => {
    const part = await charged();
    await collect(part.studentId, 5000, LEAVE);
    await endEnrollment(fx.db, editor, miami, part.enrollmentId, {}, LEAVE);
    expect(await ledgerAt(part.studentId, "2027-01-01")).toMatchObject({ owes: 15000, credit: 0 });

    const late = await charged();
    await endEnrollment(fx.db, editor, miami, late.enrollmentId, { endDate: "2027-01-02" }, LEAVE);
    expect(await ledgerAt(late.studentId, "2027-01-02")).toMatchObject({ owes: 20000 });
  });
});

describe("the nightly job in batches (ruling 28)", () => {
  it("keeps what was done when a batch fails, and the next night does the rest", async () => {
    const ids: string[] = [];
    for (let i = 0; i < 5; i++) ids.push((await setup({ start: "2027-03-01" })).studentId);
    ids.sort();
    const at = new Date("2027-03-10T10:00:00Z");
    await fx.db.execute(
      sql.raw(`CREATE FUNCTION stop_charge() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN IF NEW.student_id = '${ids[2]}' THEN RAISE EXCEPTION 'stopped'; END IF; RETURN NEW; END $$`),
    );
    await fx.db.execute(
      sql`CREATE TRIGGER stop_charge BEFORE INSERT ON charges FOR EACH ROW EXECUTE FUNCTION stop_charge()`,
    );
    const missing = async () => {
      const left: string[] = [];
      for (const id of ids) if ((await chargesOf(id)).length === 0) left.push(id);
      return left;
    };
    try {
      await expect(runMonthlyCharges(fx.db, at, 1)).rejects.toThrow();
      expect(await missing()).toEqual([ids[2]]);
    } finally {
      await fx.db.execute(sql`DROP TRIGGER stop_charge ON charges`);
      await fx.db.execute(sql`DROP FUNCTION stop_charge()`);
    }
    expect(await runMonthlyCharges(fx.db, at)).toEqual({ created: 1 });
    expect(await missing()).toEqual([]);
  });

  it("only students with credit cost extra queries; a batch holds the branch, then its students in id order", async () => {
    const at = new Date("2027-04-10T10:00:00Z");
    await runMonthlyCharges(fx.db, at); // the other tests' students
    const run = async (n: number) => {
      for (let i = 0; i < n; i++) await setup({ start: "2027-04-01", branch: "seouf" });
      const spy = spied();
      expect(await runMonthlyCharges(spy.db, at)).toEqual({ created: n });
      return spy.statements;
    };
    const one = await run(1);
    const six = await run(6);
    expect(six.length).toBe(one.length);
    const locks = six.filter((q) => q.includes("for update") || q.includes("for key share"));
    expect(locks).toHaveLength(2);
    expect(locks[0]).toMatch(/from "centers".*for key share/);
    expect(locks[1]).toMatch(/order by s\.id for update/);
    // Everyone charged already: no student is locked at all.
    const spy = spied();
    expect(await runMonthlyCharges(spy.db, at)).toEqual({ created: 0 });
    expect(spy.statements.some((q) => q.includes("for update"))).toBe(false);
  });
});

describe("changing group mid-month pays only the first group (ruling 29)", () => {
  const day = (d: string) => new Date(`${d}T09:00:00Z`);
  const JAN = "2027-01";

  /** A group of `of`'s subject, with its own fee. */
  async function sibling(of: string, monthlyFee = 30000) {
    const [{ subjectId }] = await fx.db.select({ subjectId: groups.subjectId }).from(groups).where(eq(groups.id, of));
    const g = await makeGroup(fx, "miami", { monthlyFee });
    await fx.db.update(groups).set({ subjectId }).where(eq(groups.id, g.id));
    return g.id;
  }
  /** A student in group A (200 pounds) since 1 December, December charged; and B (300), the same subject. */
  async function inA() {
    const a = (await makeGroup(fx, "miami")).id;
    const s = await makeStudent(fx, "miami");
    const first = await enrol(s.id, a, day("2026-12-01"));
    return { id: s.id, a, b: await sibling(a), first: first.id };
  }
  const leave = (enrollmentId: string, d: string) => endEnrollment(fx.db, editor, miami, enrollmentId, {}, day(d));
  /** The fees of a month that stand: the group and the amount. */
  async function fees(studentId: string, period = PERIOD) {
    const rows = await fx.db
      .select({ groupId: enrollments.groupId, amount: charges.amount })
      .from(charges)
      .innerJoin(enrollments, eq(enrollments.id, charges.enrollmentId))
      .where(and(eq(charges.studentId, studentId), eq(charges.period, period), isNull(charges.waivedAt)))
      .orderBy(asc(charges.createdAt));
    return rows.map((r) => [r.groupId, r.amount]);
  }
  const nightly = (d: string) => runMonthlyCharges(fx.db, day(d));

  it("left, then joined: no fee for the new group, by enrolment, profile, collect or the job; next month it pays", async () => {
    const s = await inA();
    await leave(s.first, "2026-12-10");
    await enrol(s.id, s.b, day("2026-12-12"));
    await studentMoney(fx.db, owner, miami, s.id, day("2026-12-13"));
    await collectContext(fx.db, owner, miami, s.id, day("2026-12-13"));
    await nightly("2026-12-20");
    expect(await chargesOf(s.id)).toHaveLength(1);
    expect(await fees(s.id)).toEqual([[s.a, 20000]]);
    await nightly("2027-01-02");
    expect(await fees(s.id, JAN)).toEqual([[s.b, 30000]]);
  });

  it("joined, then left: the new group's fee is forgiven with its own reason, and its credit comes back", async () => {
    const s = await inA();
    await collect(s.id, 60000, day("2026-12-02")); // A's 200 on the receipt, 400 of credit
    const second = await enrol(s.id, s.b, day("2026-12-10"));
    expect(await ledgerAt(s.id)).toMatchObject({ credit: 10000 });
    await leave(s.first, "2026-12-10");
    expect(await fees(s.id)).toEqual([[s.a, 20000]]);
    expect(await ledgerAt(s.id)).toMatchObject({ credit: 40000, owes: 0 });
    const b = (await chargesOf(s.id)).find((c) => c.enrollmentId === second.id)!;
    expect(b.waiveReason).toBe(CHANGED_GROUP_REASON);
    expect(new Set([CHANGED_GROUP_REASON, NEVER_RAN_REASON, LEFT_BEFORE_REASON]).size).toBe(3);
    expect((await autoWaives(s.id)).map((l) => l.details)).toMatchObject([
      { groupId: s.b, period: PERIOD, amount: 30000, creditReturned: 30000, reason: CHANGED_GROUP_REASON },
    ]);
    // The reason reaches the screen.
    const shown = (await ledgerAt(s.id)).charges.find((c) => c.id === b.id)!;
    expect(shown.waiveReason).toBe(CHANGED_GROUP_REASON);
    expect(await ensure({ period: PERIOD, studentId: s.id })).toEqual({ created: 0 });
    await nightly("2027-01-02");
    expect(await fees(s.id, JAN)).toEqual([[s.b, 30000]]);
  });

  it("joined, then deactivated: only the first group's fee stands, after coming back too", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(NOW);
    const s = await inA();
    await enrol(s.id, s.b, day("2026-12-10"));
    expect(await fees(s.id)).toHaveLength(2);
    await setStudentActive(fx.db, editor, miami, s.id, false);
    expect(await fees(s.id)).toEqual([[s.a, 20000]]);
    await setStudentActive(fx.db, editor, miami, s.id, true);
    await enrol(s.id, s.b, day("2026-12-20"));
    expect(await fees(s.id)).toEqual([[s.a, 20000]]);
  });

  it("the new fee has money from a receipt: left for a person", async () => {
    const s = await inA();
    await enrol(s.id, s.b, day("2026-12-10"));
    await collect(s.id, 25000, day("2026-12-10")); // all of A, 50 of B
    await leave(s.first, "2026-12-10");
    expect(await fees(s.id)).toHaveLength(2);
    expect(await ledgerAt(s.id)).toMatchObject({ owes: 25000 });
    expect(await autoWaives(s.id)).toEqual([]);
  });

  it("the first group's fee forgiven by hand: the new group is still not charged, whichever came first", async () => {
    for (const forgiveFirst of [true, false]) {
      const s = await inA();
      const [c] = await chargesOf(s.id);
      const forgive = () => waiveCharge(fx.db, owner, miami, c.id, "سماح", NOW);
      if (forgiveFirst) await forgive();
      await leave(s.first, "2026-12-10");
      await enrol(s.id, s.b, day("2026-12-10"));
      if (!forgiveFirst) await forgive();
      await nightly("2026-12-21");
      expect(await fees(s.id)).toEqual([]);
      expect(await chargesOf(s.id)).toHaveLength(1);
    }
  });

  it("the first group was a mistake (the same day): the new group is charged, whichever came first", async () => {
    const a = (await makeGroup(fx, "miami")).id;
    const b = await sibling(a);
    for (const joinFirst of [true, false]) {
      const s = await makeStudent(fx, "miami");
      const first = await enrol(s.id, a);
      if (joinFirst) await enrol(s.id, b);
      await endEnrollment(fx.db, editor, miami, first.id, {}, NOW);
      if (!joinFirst) await enrol(s.id, b);
      expect(await fees(s.id)).toEqual([[b, 30000]]);
    }
  });

  it("left on the 1st: that month is the new group's", async () => {
    for (const joinFirst of [true, false]) {
      const s = await inA();
      await nightly("2027-01-01");
      if (joinFirst) await enrol(s.id, s.b, day("2027-01-01"));
      await leave(s.first, "2027-01-01");
      if (!joinFirst) await enrol(s.id, s.b, day("2027-01-01"));
      expect(await fees(s.id)).toEqual([[s.a, 20000]]);
      expect(await fees(s.id, JAN)).toEqual([[s.b, 30000]]);
    }
  });

  it("A, B, C in one month pays only A, left first or joined first", async () => {
    for (const joinFirst of [true, false]) {
      const s = await inA();
      const c = await sibling(s.a, 40000);
      let current = s.first;
      for (const [next, d] of [[s.b, "2026-12-08"], [c, "2026-12-15"]]) {
        if (!joinFirst) await leave(current, d);
        const joined = await enrol(s.id, next, day(d));
        if (joinFirst) await leave(current, d);
        current = joined.id;
      }
      await nightly("2026-12-22");
      expect(await fees(s.id)).toEqual([[s.a, 20000]]);
      await nightly("2027-01-02");
      expect(await fees(s.id, JAN)).toEqual([[c, 40000]]);
    }
  });

  it("back to the first group in the same month: it is charged once, never twice and never not at all", async () => {
    for (const joinFirst of [true, false]) {
      for (const forgiven of [false, true]) {
        const s = await inA();
        const [own] = await chargesOf(s.id);
        if (joinFirst) {
          const second = await enrol(s.id, s.b, day("2026-12-08"));
          await leave(s.first, "2026-12-08");
          await enrol(s.id, s.a, day("2026-12-15"));
          await leave(second.id, "2026-12-15");
        } else {
          await leave(s.first, "2026-12-08");
          const second = await enrol(s.id, s.b, day("2026-12-08"));
          await leave(second.id, "2026-12-15");
          if (forgiven) await waiveCharge(fx.db, owner, miami, own.id, "سماح", NOW);
          await enrol(s.id, s.a, day("2026-12-15"));
        }
        if (joinFirst && forgiven) await waiveCharge(fx.db, owner, miami, own.id, "سماح", NOW);
        await nightly("2026-12-23");
        expect(await fees(s.id)).toEqual(forgiven ? [] : [[s.a, 20000]]);
        await nightly("2027-01-02");
        expect(await fees(s.id, JAN)).toEqual([[s.a, 20000]]);
      }
    }
  });

  it("tried another group and stayed in the first: both were open, both are owed", async () => {
    const s = await inA();
    const second = await enrol(s.id, s.b, day("2026-12-08"));
    await leave(second.id, "2026-12-12");
    await nightly("2026-12-24");
    expect(await fees(s.id)).toEqual([[s.a, 20000], [s.b, 30000]]);
  });

  it("another subject, or both groups held from before the month: each is charged", async () => {
    const s = await inA();
    const other = (await makeGroup(fx, "miami")).id;
    await leave(s.first, "2026-12-10");
    await enrol(s.id, other, day("2026-12-10"));
    expect(await fees(s.id)).toEqual([[s.a, 20000], [other, 20000]]);

    const two = await inA();
    await enrol(two.id, two.b, day("2026-12-01"));
    await nightly("2027-01-02");
    await leave(two.first, "2027-01-10");
    expect(await fees(two.id, JAN)).toHaveLength(2);
  });

  it("the first group wasn't charged yet when the student moved: one run charges it, not the new one", async () => {
    const viaJob = await setup({ start: "2026-11-01", end: "2026-12-10" });
    await fx.db.insert(enrollments).values({
      centerId: viaJob.centerId,
      studentId: viaJob.studentId,
      groupId: await sibling(viaJob.groupId),
      startDate: "2026-12-10",
    });
    await nightly("2026-12-25");
    expect(await fees(viaJob.studentId)).toEqual([[viaJob.groupId, 20000]]);

    const viaDesk = await setup({ start: "2026-11-01", end: "2026-12-10" });
    await enrol(viaDesk.studentId, await sibling(viaDesk.groupId), day("2026-12-10"));
    expect(await fees(viaDesk.studentId)).toEqual([[viaDesk.groupId, 20000]]);
  });

  it("a first group with no fee of its own doesn't cover the month; nothing is charged before the first billed month", async () => {
    const free = await setup({ start: "2026-11-01", override: 0 });
    await endEnrollment(fx.db, editor, miami, free.enrollmentId, {}, day("2026-12-10"));
    const b = await sibling(free.groupId);
    await enrol(free.studentId, b, day("2026-12-10"));
    expect(await fees(free.studentId)).toEqual([[b, 30000]]);

    await fx.db.update(centers).set({ feesFrom: "2027-01" }).where(eq(centers.id, fx.miamiId));
    try {
      const s = await inA();
      await leave(s.first, "2026-12-10");
      await enrol(s.id, s.b, day("2026-12-10"));
      expect(await chargesOf(s.id)).toEqual([]);
      await nightly("2027-01-02");
      expect(await fees(s.id, JAN)).toEqual([[s.b, 30000]]);
    } finally {
      await fx.db.update(centers).set({ feesFrom: null }).where(eq(centers.id, fx.miamiId));
    }
  });

  // A costs 300 pounds and B 400, the same subject.
  const A = 30000;
  const B = 40000;

  /** A student whose A starts on `from`, and B, not joined yet. */
  async function pair(from: string, o: { feeA?: number } = {}) {
    const a = (await makeGroup(fx, "miami", { monthlyFee: o.feeA ?? A })).id;
    const s = await makeStudent(fx, "miami");
    const first = await enrol(s.id, a, day(from));
    return { id: s.id, a, b: await sibling(a, B), first: first.id };
  }

  const moves = [
    { name: "the day they joined it", from: "2026-12-05", on: "2026-12-05", period: PERIOD, later: "2026-12-20" },
    { name: "on the 1st", from: "2026-12-01", on: "2027-01-01", period: JAN, later: "2027-01-20" },
  ];
  for (const m of moves) {
    for (const joinFirst of [false, true]) {
      const order = joinFirst ? "joined B, then left A" : "left A, then joined B";
      /** Moves from A to B on `m.on`, after paying `paid` at the desk that day. */
      const move = async (paid: number) => {
        const s = await pair(m.from);
        if (m.period === JAN) {
          await collect(s.id, A, day("2026-12-02"));
          await nightly(m.on);
        }
        if (paid > 0) await collect(s.id, paid, day(m.on));
        if (joinFirst) await enrol(s.id, s.b, day(m.on));
        await leave(s.first, m.on);
        if (!joinFirst) await enrol(s.id, s.b, day(m.on));
        await nightly(m.later);
        return s;
      };
      const paidFor = async (studentId: string) => {
        const [p] = await fx.db
          .select({ id: payments.id })
          .from(payments)
          .innerJoin(paymentAllocations, eq(paymentAllocations.paymentId, payments.id))
          .innerJoin(charges, eq(charges.id, paymentAllocations.chargeId))
          .where(and(eq(payments.studentId, studentId), eq(charges.period, m.period)));
        return p.id;
      };

      it(`A paid, left ${m.name} (${order}): A's fee covers the month, B's starts the next`, async () => {
        const s = await move(A);
        expect(await fees(s.id, m.period)).toEqual([[s.a, A]]);
        expect(await ledgerAt(s.id, m.later)).toMatchObject({ owes: 0, credit: 0 });
        const next = m.period === JAN ? "2027-02" : JAN;
        await nightly(`${next}-02`);
        expect(await fees(s.id, next)).toEqual([[s.b, B]]);
      });

      it(`A partly paid, left ${m.name} (${order}): the rest of A is owed, not B`, async () => {
        const s = await move(10000);
        expect(await fees(s.id, m.period)).toEqual([[s.a, A]]);
        expect(await ledgerAt(s.id, m.later)).toMatchObject({ owes: 20000 });
      });

      it(`A not paid, left ${m.name} (${order}): A is forgiven and B is charged`, async () => {
        const s = await move(0);
        expect(await fees(s.id, m.period)).toEqual([[s.b, B]]);
        expect(await ledgerAt(s.id, m.later)).toMatchObject({ owes: B });
      });

      it(`A paid, left ${m.name} (${order}), then the receipt is cancelled: A's fee alone is owed`, async () => {
        const s = await move(A);
        await voidPayment(fx.db, owner, miami, await paidFor(s.id), "غلط", day(m.later));
        await nightly(m.later);
        await collectContext(fx.db, owner, miami, s.id, day(m.later));
        expect(await fees(s.id, m.period)).toEqual([[s.a, A]]);
        expect(await ledgerAt(s.id, m.later)).toMatchObject({ owes: A, credit: 0 });
      });
    }
  }

  it("A paid from credit only, left the same day: the credit comes back and pays B, in both orders", async () => {
    for (const joinFirst of [false, true]) {
      const s = await pair("2026-12-01");
      await fx.db.update(enrollments).set({ endDate: "2026-12-01" }).where(eq(enrollments.id, s.first));
      await fx.db.delete(charges).where(eq(charges.studentId, s.id));
      await collect(s.id, A, day("2026-12-02"));
      const wrong = await enrol(s.id, s.a, day("2026-12-05"));
      if (joinFirst) await enrol(s.id, s.b, day("2026-12-05"));
      await leave(wrong.id, "2026-12-05");
      if (!joinFirst) await enrol(s.id, s.b, day("2026-12-05"));
      expect(await fees(s.id)).toEqual([[s.b, B]]);
      expect(await ledgerAt(s.id)).toMatchObject({ owes: B - A, credit: 0 });
    }
  });

  it("A could not be charged when the student moved and can be later: only B's fee stands", async () => {
    const reopen: [string, (groupId: string) => Promise<unknown>, (groupId: string) => Promise<unknown>][] = [
      [
        "a price",
        (id) => fx.db.update(groups).set({ monthlyFee: 0 }).where(eq(groups.id, id)),
        (id) => fx.db.update(groups).set({ monthlyFee: A }).where(eq(groups.id, id)),
      ],
      [
        "a pause",
        (id) => fx.db.insert(groupPauses).values({ centerId: fx.miamiId, groupId: id, fromMonth: PERIOD, toMonth: PERIOD }),
        (id) => fx.db.delete(groupPauses).where(eq(groupPauses.groupId, id)),
      ],
      [
        "switched off",
        (id) => fx.db.update(groups).set({ active: false }).where(eq(groups.id, id)),
        (id) => fx.db.update(groups).set({ active: true }).where(eq(groups.id, id)),
      ],
    ];
    for (const [name, close, open] of reopen) {
      for (const joinFirst of [false, true]) {
        const s = await setup({ start: "2026-11-01", groupFee: A });
        await close(s.groupId);
        const b = await sibling(s.groupId, B);
        if (joinFirst) await enrol(s.studentId, b, day("2026-12-05"));
        await leave(s.enrollmentId, "2026-12-05");
        if (!joinFirst) await enrol(s.studentId, b, day("2026-12-05"));
        expect(await fees(s.studentId), name).toEqual([[b, B]]);
        await open(s.groupId);
        await nightly("2026-12-08");
        await studentMoney(fx.db, owner, miami, s.studentId, day("2026-12-09"));
        expect(await fees(s.studentId), name).toEqual([[b, B]]);
      }
    }
  });

  it("A gets a price after the student left it: charged when B was a mistake, or is another subject", async () => {
    const mistake = await setup({ start: "2026-11-01", groupFee: 0 });
    await leave(mistake.enrollmentId, "2026-12-05");
    const wrong = await enrol(mistake.studentId, await sibling(mistake.groupId, B), day("2026-12-05"));
    await leave(wrong.id, "2026-12-05");
    const other = await setup({ start: "2026-11-01", groupFee: 0 });
    await leave(other.enrollmentId, "2026-12-05");
    const physics = (await makeGroup(fx, "miami", { monthlyFee: B })).id;
    await enrol(other.studentId, physics, day("2026-12-05"));
    for (const s of [mistake, other]) await fx.db.update(groups).set({ monthlyFee: A }).where(eq(groups.id, s.groupId));
    await nightly("2026-12-08");
    expect(await fees(mistake.studentId)).toEqual([[mistake.groupId, A]]);
    expect(await fees(other.studentId)).toEqual([[physics, B], [other.groupId, A]]);
  });
});
