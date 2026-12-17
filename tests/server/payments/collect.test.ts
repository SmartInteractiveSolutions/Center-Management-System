import { and, asc, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  activityLog,
  charges,
  enrollments,
  paymentAllocations,
  payments,
  receiptCounters,
  studentCards,
  students,
  termCleanups,
} from "@/db/schema";
import { AppError, ForbiddenError, NotFoundError, ValidationError } from "@/lib/errors";
import type { Actor } from "@/server/actor";
import { collectContext, collectPayment, findStudentForCollect, nextReceiptNo } from "@/server/payments/collect";
import { readLedger } from "@/server/payments/ledger";
import type { CenterScope } from "@/server/scope";
import { createFixture, makeActor, makeBatch, makeGroup, makeStudent, type Fixture } from "../../helpers/fixtures";
import { testScope } from "../../helpers/scope";
import { closeTestDb } from "../../helpers/test-db";

// Taking money (spec §5.5): allocation in both modes, receipt numbers, snapshots, refusals,
// concurrency and branch isolation; and the collect screen's context.

let fx: Fixture;
let owner: Actor;
let collector: Actor;
let viewer: Actor;
let miami: CenterScope;
let seouf: CenterScope;
let all: CenterScope;

/** 2026-12-14 10:00 in Cairo. */
const NOW = new Date("2026-12-14T08:00:00Z");
const TODAY = "2026-12-14";

beforeAll(async () => {
  fx = await createFixture();
  owner = await makeActor(fx, { role: "owner", username: "owner1" });
  collector = await makeActor(fx, {
    role: "staff",
    center: "miami",
    username: "mcollect",
    permissions: ["payments.view", "payments.add"],
  });
  viewer = await makeActor(fx, { role: "staff", center: "miami", username: "mview", permissions: ["payments.view"] });
  miami = await testScope(fx, fx.miamiId);
  seouf = await testScope(fx, fx.seoufId);
  all = await testScope(fx, "all");
});
afterAll(async () => {
  await closeTestDb(fx.db);
});

type Branch = "miami" | "seouf";
type Kid = { id: string; code: string; centerId: string; enrollmentId: string; groupId: string };

const centerOf = (f: Fixture, b: Branch) => (b === "miami" ? f.miamiId : f.seoufId);

/** A student with one open enrolment (from Sep 2026) in a fresh group of `fee` piasters. */
async function kid(branch: Branch = "miami", o: { fee?: number; f?: Fixture } = {}): Promise<Kid> {
  const f = o.f ?? fx;
  const group = await makeGroup(f, branch, { monthlyFee: o.fee ?? 6000 });
  const s = await makeStudent(f, branch);
  const centerId = centerOf(f, branch);
  const [e] = await f.db
    .insert(enrollments)
    .values({ centerId, studentId: s.id, groupId: group.id, startDate: "2026-09-01" })
    .returning();
  return { id: s.id, code: s.code, centerId, enrollmentId: e.id, groupId: group.id };
}

/** A monthly charge of the kid's enrolment, inserted directly. */
async function charge(k: Kid, period: string, amount: number, o: { waived?: boolean; f?: Fixture } = {}) {
  const f = o.f ?? fx;
  const [row] = await f.db
    .insert(charges)
    .values({
      centerId: k.centerId,
      studentId: k.id,
      kind: "monthly",
      enrollmentId: k.enrollmentId,
      period,
      amount,
      dueDate: `${period}-01`,
      ...(o.waived ? { waivedAt: new Date(), waiveReason: "سماح" } : {}),
    })
    .returning();
  return row;
}

let directReceipt = 90_000;

/** An old payment fully spent on `chargeId`, inserted directly (outside the receipt counter). */
async function paidBefore(k: Kid, chargeId: string, amount: number) {
  const [p] = await fx.db
    .insert(payments)
    .values({ centerId: k.centerId, studentId: k.id, receiptNo: ++directReceipt, amount, owesAfter: 0, creditAfter: 0 })
    .returning();
  await fx.db.insert(paymentAllocations).values({ centerId: k.centerId, paymentId: p.id, chargeId, amount });
  return p;
}

async function allocationsOfPayment(paymentId: string, f: Fixture = fx) {
  return f.db
    .select({ chargeId: paymentAllocations.chargeId, amount: paymentAllocations.amount, onReceipt: paymentAllocations.onReceipt })
    .from(paymentAllocations)
    .where(eq(paymentAllocations.paymentId, paymentId))
    .orderBy(asc(paymentAllocations.createdAt), asc(paymentAllocations.amount));
}

async function paymentRow(id: string, f: Fixture = fx) {
  const [row] = await f.db.select().from(payments).where(eq(payments.id, id));
  return row;
}

async function paymentCount(studentId: string) {
  const [row] = await fx.db
    .select({ n: sql<number>`count(*)`.mapWith(Number) })
    .from(payments)
    .where(eq(payments.studentId, studentId));
  return row.n;
}

async function failure(p: Promise<unknown>): Promise<unknown> {
  try {
    await p;
  } catch (err) {
    return err;
  }
  throw new Error("expected a failure");
}

const codeOf = (err: unknown) => (err as AppError).payload.code;

describe("collectPayment: default mode (oldest first, due or not)", () => {
  // First in the file: the branches' receipt counters start here.
  it("pays Nov's 4000 left then 3000 of Dec, numbers receipts per branch from 1, snapshots and logs", async () => {
    const k = await kid();
    const nov = await charge(k, "2026-11", 6000);
    const dec = await charge(k, "2026-12", 6000);
    await paidBefore(k, nov.id, 2000);

    const r = await collectPayment(fx.db, collector, miami, { studentId: k.id, amount: 7000 }, NOW);
    expect(r.receiptNo).toBe(1);

    const ledger = await readLedger(fx.db, k.centerId, k.id, TODAY);
    expect(ledger.charges.map((c) => [c.id, c.paid, c.status])).toEqual([
      [nov.id, 6000, "paid"],
      [dec.id, 3000, "partial"],
    ]);
    expect(ledger).toMatchObject({ credit: 0, owes: 3000 });

    const p = await paymentRow(r.paymentId);
    expect(p).toMatchObject({
      centerId: fx.miamiId,
      studentId: k.id,
      receiptNo: 1,
      amount: 7000,
      receivedBy: collector.userId,
      owesAfter: 3000,
      creditAfter: 0,
      note: null,
      voidedAt: null,
    });
    expect(p.receivedAt.getTime()).toBe(NOW.getTime());
    expect(await allocationsOfPayment(r.paymentId)).toEqual(
      expect.arrayContaining([
        { chargeId: nov.id, amount: 4000, onReceipt: true },
        { chargeId: dec.id, amount: 3000, onReceipt: true },
      ]),
    );
    expect(await allocationsOfPayment(r.paymentId)).toHaveLength(2);

    const logs = await fx.db
      .select()
      .from(activityLog)
      .where(and(eq(activityLog.action, "payment.collect"), eq(activityLog.entityId, k.id)));
    expect(logs).toHaveLength(1);
    expect(logs[0]).toMatchObject({ userId: collector.userId, centerId: fx.miamiId, entity: "student" });
    expect(logs[0].details).toMatchObject({ receiptNo: 1, amount: 7000, paymentId: r.paymentId });

    const again = await collectPayment(fx.db, collector, miami, { studentId: k.id, amount: 1000 }, NOW);
    expect(again.receiptNo).toBe(2);

    const other = await kid("seouf");
    await charge(other, "2026-12", 6000);
    const first = await collectPayment(fx.db, owner, seouf, { studentId: other.id, amount: 500 }, NOW);
    expect(first.receiptNo).toBe(1);
  });

  it("pays fees not due yet too, and keeps what is left as credit", async () => {
    const k = await kid();
    const dec = await charge(k, "2026-12", 6000);
    const jan = await charge(k, "2027-01", 6000);
    const r = await collectPayment(fx.db, owner, miami, { studentId: k.id, amount: 15000 }, NOW);
    const ledger = await readLedger(fx.db, k.centerId, k.id, TODAY);
    expect(ledger.charges.map((c) => [c.id, c.paid])).toEqual([
      [dec.id, 6000],
      [jan.id, 6000],
    ]);
    expect(ledger).toMatchObject({ credit: 3000, owes: 0 });
    expect(await paymentRow(r.paymentId)).toMatchObject({ owesAfter: 0, creditAfter: 3000 });
  });

  it("does not spend older credit: only this payment's money is allocated", async () => {
    const k = await kid();
    await collectPayment(fx.db, owner, miami, { studentId: k.id, amount: 5000 }, NOW); // all credit
    const dec = await charge(k, "2026-12", 6000);
    const r = await collectPayment(fx.db, owner, miami, { studentId: k.id, amount: 1000 }, NOW);
    expect(await allocationsOfPayment(r.paymentId)).toEqual([{ chargeId: dec.id, amount: 1000, onReceipt: true }]);
    const ledger = await readLedger(fx.db, k.centerId, k.id, TODAY);
    expect(ledger).toMatchObject({ credit: 5000, dueNow: 5000, owes: 0 });
    expect(await paymentRow(r.paymentId)).toMatchObject({ owesAfter: 0, creditAfter: 5000 });
  });

  it("a note over 200 characters is refused with the limit", async () => {
    const k = await kid();
    const err = await failure(collectPayment(fx.db, owner, miami, { studentId: k.id, amount: 100, note: "x".repeat(201) }, NOW));
    expect((err as ValidationError).fieldErrors?.note).toEqual({ code: "tooLong", params: { max: 200 } });
  });

  it("stores a trimmed note; an empty note is null", async () => {
    const k = await kid();
    const a = await collectPayment(fx.db, owner, miami, { studentId: k.id, amount: 100, note: "  من الأب  " }, NOW);
    const b = await collectPayment(fx.db, owner, miami, { studentId: k.id, amount: 100, note: "   " }, NOW);
    expect((await paymentRow(a.paymentId)).note).toBe("من الأب");
    expect((await paymentRow(b.paymentId)).note).toBeNull();
  });
});

describe("collectPayment: ticked mode", () => {
  it("pays only the ticked fee; the rest is credit", async () => {
    const k = await kid();
    const nov = await charge(k, "2026-11", 6000);
    const dec = await charge(k, "2026-12", 6000);
    const r = await collectPayment(fx.db, owner, miami, { studentId: k.id, amount: 8000, chargeIds: [dec.id] }, NOW);
    const ledger = await readLedger(fx.db, k.centerId, k.id, TODAY);
    expect(ledger.charges.map((c) => [c.id, c.paid, c.status])).toEqual([
      [nov.id, 0, "open"],
      [dec.id, 6000, "paid"],
    ]);
    expect(ledger.credit).toBe(2000);
    expect(await allocationsOfPayment(r.paymentId)).toEqual([{ chargeId: dec.id, amount: 6000, onReceipt: true }]);
    // owes = max(0, dueNow 6000 − credit 2000)
    expect(await paymentRow(r.paymentId)).toMatchObject({ owesAfter: 4000, creditAfter: 2000 });
  });

  it("pays the ticked fees oldest first, whatever order they were ticked in", async () => {
    const k = await kid();
    const nov = await charge(k, "2026-11", 6000);
    const dec = await charge(k, "2026-12", 6000);
    const jan = await charge(k, "2027-01", 6000);
    await collectPayment(fx.db, owner, miami, { studentId: k.id, amount: 7000, chargeIds: [jan.id, nov.id] }, NOW);
    const ledger = await readLedger(fx.db, k.centerId, k.id, TODAY);
    expect(ledger.charges.map((c) => [c.id, c.paid])).toEqual([
      [nov.id, 6000],
      [dec.id, 0],
      [jan.id, 1000],
    ]);
    expect(ledger.credit).toBe(0);
  });

  it("no ticks: everything is credit", async () => {
    const k = await kid();
    await charge(k, "2026-12", 6000);
    const r = await collectPayment(fx.db, owner, miami, { studentId: k.id, amount: 3000, chargeIds: [] }, NOW);
    expect(await allocationsOfPayment(r.paymentId)).toEqual([]);
    expect(await paymentRow(r.paymentId)).toMatchObject({ owesAfter: 3000, creditAfter: 3000 });
  });

  it("a ticked fee that isn't open any more is chargeNotOpen, and nothing is written", async () => {
    const k = await kid();
    const dec = await charge(k, "2026-12", 6000);
    const nov = await charge(k, "2026-11", 6000, { waived: true });
    const otherKid = await kid();
    const others = await charge(otherKid, "2026-12", 6000);
    await collectPayment(fx.db, owner, miami, { studentId: k.id, amount: 6000 }, NOW); // someone paid Dec
    const before = await paymentCount(k.id);

    for (const chargeIds of [[dec.id], [nov.id], [others.id], ["nope"], [crypto.randomUUID()]]) {
      const err = await failure(collectPayment(fx.db, owner, miami, { studentId: k.id, amount: 6000, chargeIds }, NOW));
      expect(err).toBeInstanceOf(ValidationError);
      expect(codeOf(err)).toBe("chargeNotOpen");
    }
    expect(await paymentCount(k.id)).toBe(before);
  });
});

describe("collectPayment: refusals", () => {
  it("refuses an amount that isn't a whole number of piasters from 1 to 999999999", async () => {
    const k = await kid();
    for (const amount of [0, -5, 1.5, 1_000_000_000, Number.NaN, "100" as unknown as number]) {
      const err = await failure(collectPayment(fx.db, owner, miami, { studentId: k.id, amount }, NOW));
      expect(err).toBeInstanceOf(ValidationError);
      expect((err as ValidationError).fieldErrors?.amount).toBeDefined();
    }
    expect(await paymentCount(k.id)).toBe(0);
    const max = await collectPayment(fx.db, owner, miami, { studentId: k.id, amount: 999_999_999 }, NOW);
    expect((await paymentRow(max.paymentId)).amount).toBe(999_999_999);
  });

  it("a deleted or hidden student is not found; an inactive student may still pay", async () => {
    const gone = await kid();
    await fx.db.update(students).set({ deletedAt: new Date() }).where(eq(students.id, gone.id));
    expect(await failure(collectPayment(fx.db, owner, miami, { studentId: gone.id, amount: 100 }, NOW))).toBeInstanceOf(
      NotFoundError,
    );

    const hidden = await kid();
    const [cleanup] = await fx.db
      .insert(termCleanups)
      .values({ centerId: fx.miamiId, purgeAfter: new Date(Date.now() + 7 * 864e5) })
      .returning();
    await fx.db.update(students).set({ cleanupId: cleanup.id, status: "inactive" }).where(eq(students.id, hidden.id));
    expect(await failure(collectPayment(fx.db, owner, miami, { studentId: hidden.id, amount: 100 }, NOW))).toBeInstanceOf(
      NotFoundError,
    );
    expect(await paymentCount(gone.id)).toBe(0);
    expect(await paymentCount(hidden.id)).toBe(0);

    const off = await kid();
    await charge(off, "2026-11", 6000);
    await fx.db.update(students).set({ status: "inactive" }).where(eq(students.id, off.id));
    await collectPayment(fx.db, owner, miami, { studentId: off.id, amount: 6000 }, NOW);
    expect((await readLedger(fx.db, off.centerId, off.id, TODAY)).owes).toBe(0);
  });

  it("needs payments.add and one branch; another branch's or a malformed student id is not found", async () => {
    const k = await kid();
    expect(await failure(collectPayment(fx.db, viewer, miami, { studentId: k.id, amount: 100 }, NOW))).toBeInstanceOf(
      ForbiddenError,
    );
    const err = await failure(collectPayment(fx.db, owner, all, { studentId: k.id, amount: 100 }, NOW));
    expect(err).toBeInstanceOf(ForbiddenError);
    expect(codeOf(err)).toBe("chooseBranch");
    expect(await failure(collectPayment(fx.db, owner, seouf, { studentId: k.id, amount: 100 }, NOW))).toBeInstanceOf(
      NotFoundError,
    );
    expect(await failure(collectPayment(fx.db, owner, miami, { studentId: "nope", amount: 100 }, NOW))).toBeInstanceOf(
      NotFoundError,
    );
    expect(await paymentCount(k.id)).toBe(0);
  });

  it("a refused collect burns no receipt number", async () => {
    const k = await kid();
    const before = await fx.db.select().from(receiptCounters).where(eq(receiptCounters.centerId, fx.miamiId));
    await failure(collectPayment(fx.db, owner, miami, { studentId: k.id, amount: 100, chargeIds: ["nope"] }, NOW));
    const after = await fx.db.select().from(receiptCounters).where(eq(receiptCounters.centerId, fx.miamiId));
    expect(after).toEqual(before);
    const r = await collectPayment(fx.db, owner, miami, { studentId: k.id, amount: 100 }, NOW);
    expect(r.receiptNo).toBe(before[0].lastNo + 1);
  });
});

describe("nextReceiptNo", () => {
  it("counts up per branch inside a transaction", async () => {
    const f = await createFixture();
    try {
      const a = await f.db.transaction((tx) => nextReceiptNo(tx, f.miamiId));
      const b = await f.db.transaction((tx) => nextReceiptNo(tx, f.miamiId));
      const c = await f.db.transaction((tx) => nextReceiptNo(tx, f.seoufId));
      expect([a, b, c]).toEqual([1, 2, 1]);
    } finally {
      await closeTestDb(f.db);
    }
  });
});

describe("collectPayment: two desks at once (Review Focus)", () => {
  it("two collects of 6000 for one 6000 fee: receipts 1 and 2, the fee paid exactly once, 6000 credit", async () => {
    const f = await createFixture();
    try {
      const boss = await makeActor(f, { role: "owner", username: "owner2" });
      const scope = await testScope(f, f.miamiId);
      const k = await kid("miami", { f });
      const dec = await charge(k, "2026-12", 6000, { f });
      const results = await Promise.all([
        collectPayment(f.db, boss, scope, { studentId: k.id, amount: 6000 }, NOW),
        collectPayment(f.db, boss, scope, { studentId: k.id, amount: 6000 }, NOW),
      ]);
      expect(results.map((r) => r.receiptNo).sort()).toEqual([1, 2]);
      const [total] = await f.db
        .select({ sum: sql<number>`COALESCE(SUM(${paymentAllocations.amount}), 0)`.mapWith(Number) })
        .from(paymentAllocations)
        .where(eq(paymentAllocations.chargeId, dec.id));
      expect(total.sum).toBe(6000);
      expect(await readLedger(f.db, k.centerId, k.id, TODAY)).toMatchObject({ credit: 6000, owes: 0 });
    } finally {
      await closeTestDb(f.db);
    }
  });
});

describe("collectContext", () => {
  it("why a fee was forgiven is only for staff who can see payments", async () => {
    const k = await kid();
    const c = await charge(k, "2026-10", 6000, { waived: true });
    await fx.db.update(charges).set({ waiveReason: "ظروف خاصة" }).where(eq(charges.id, c.id));
    const adder = await makeActor(fx, { role: "staff", center: "miami", username: "madd", permissions: ["payments.add"] });
    const seen = async (actor: Actor) =>
      (await collectContext(fx.db, actor, miami, k.id, NOW)).ledger.charges.find((x) => x.id === c.id)!;
    expect(await seen(adder)).toMatchObject({ status: "waived", waiveReason: null });
    expect(await seen(collector)).toMatchObject({ status: "waived", waiveReason: "ظروف خاصة" });
  });

  it("creates this month's fee first, then gives the student, ledger, monthly fees and this month's remaining", async () => {
    const k = await kid("miami", { fee: 6000 });
    // A second open enrolment with an override, and an ended one that doesn't count.
    const g2 = await makeGroup(fx, "miami", { monthlyFee: 9000 });
    await fx.db
      .insert(enrollments)
      .values({ centerId: k.centerId, studentId: k.id, groupId: g2.id, startDate: "2026-09-01", monthlyFeeOverride: 4000 });
    const g3 = await makeGroup(fx, "miami", { monthlyFee: 7000 });
    await fx.db
      .insert(enrollments)
      .values({ centerId: k.centerId, studentId: k.id, groupId: g3.id, startDate: "2026-09-01", endDate: "2026-11-01" });
    const nov = await charge(k, "2026-11", 6000);

    const ctx = await collectContext(fx.db, collector, miami, k.id, NOW);
    expect(ctx.student).toMatchObject({ id: k.id, code: k.code, active: true });
    expect(typeof ctx.student.name).toBe("string");
    expect(ctx.student.groups).toHaveLength(2);
    for (const g of ctx.student.groups) expect(g).toMatch(/مستوى .* – مادة .* – .* – .* – مدرس /);
    expect(ctx.monthlyFees).toBe(10000);
    // Dec's two fees were created by the call: 6000 + 4000.
    const decs = ctx.ledger.charges.filter((c) => c.label.period === "2026-12");
    expect(decs.map((c) => c.amount).sort()).toEqual([4000, 6000]);
    expect(ctx.ledger.charges[0].id).toBe(nov.id);
    expect(ctx.thisMonthRemaining).toBe(10000);
    expect(ctx.ledger).toMatchObject({ dueNow: 16000, owes: 16000, credit: 0 });

    await collectPayment(fx.db, owner, miami, { studentId: k.id, amount: 8000 }, NOW);
    const after = await collectContext(fx.db, collector, miami, k.id, NOW);
    // Nov 6000 paid, then 2000 of Dec's oldest-created fee.
    expect(after.thisMonthRemaining).toBe(8000);
    expect(after.ledger.charges).toHaveLength(3);
  });

  it("needs payments.add and one branch; another branch's, deleted or hidden student is not found", async () => {
    const k = await kid();
    expect(await failure(collectContext(fx.db, viewer, miami, k.id, NOW))).toBeInstanceOf(ForbiddenError);
    const err = await failure(collectContext(fx.db, owner, all, k.id, NOW));
    expect(codeOf(err)).toBe("chooseBranch");
    expect(await failure(collectContext(fx.db, owner, seouf, k.id, NOW))).toBeInstanceOf(NotFoundError);
    expect(await failure(collectContext(fx.db, owner, miami, "nope", NOW))).toBeInstanceOf(NotFoundError);
    await fx.db.update(students).set({ deletedAt: new Date() }).where(eq(students.id, k.id));
    expect(await failure(collectContext(fx.db, owner, miami, k.id, NOW))).toBeInstanceOf(NotFoundError);
    // Nothing was created for them.
    expect(await fx.db.select().from(charges).where(eq(charges.studentId, k.id))).toEqual([]);
  });
});

describe("findStudentForCollect", () => {
  const none = { studentName: null, currentCode: null };

  it("a student's active card finds them, inactive ones too (debts outlive the enrolment)", async () => {
    const s = await makeStudent(fx, "miami", { name: "لاقيته" });
    expect(await findStudentForCollect(fx.db, collector, miami, s.code)).toEqual({ kind: "found", studentId: s.id });
    expect(await findStudentForCollect(fx.db, collector, miami, s.code.toLowerCase().replace("-", ""))).toEqual({
      kind: "found",
      studentId: s.id,
    });
    await fx.db.update(students).set({ status: "inactive" }).where(eq(students.id, s.id));
    expect(await findStudentForCollect(fx.db, collector, miami, s.code)).toEqual({ kind: "found", studentId: s.id });
  });

  it("refuses for the attendance scan's reasons", async () => {
    const other = await makeStudent(fx, "seouf");
    const blank = await makeBatch(fx, "miami", 1);
    expect(await findStudentForCollect(fx.db, collector, miami, "hello")).toEqual({ kind: "refused", reason: "invalid", ...none });
    expect(await findStudentForCollect(fx.db, collector, miami, other.code)).toEqual({
      kind: "refused",
      reason: "otherBranch",
      ...none,
    });
    expect(await findStudentForCollect(fx.db, collector, miami, "M-999999")).toEqual({ kind: "refused", reason: "unknown", ...none });
    expect(await findStudentForCollect(fx.db, collector, miami, blank.codes[0])).toEqual({
      kind: "refused",
      reason: "blank",
      ...none,
    });

    const lost = await makeStudent(fx, "miami", { name: "ضاع كارته" });
    const replacement = await makeBatch(fx, "miami", 1);
    await fx.db
      .update(studentCards)
      .set({ status: "retired", retiredReason: "lost", retiredAt: new Date() })
      .where(eq(studentCards.id, lost.cardId));
    await fx.db
      .update(studentCards)
      .set({ status: "active", studentId: lost.id, assignedAt: new Date() })
      .where(eq(studentCards.code, replacement.codes[0]));
    expect(await findStudentForCollect(fx.db, collector, miami, lost.code)).toEqual({
      kind: "refused",
      reason: "lost",
      studentName: "ضاع كارته",
      currentCode: replacement.codes[0],
    });

    const gone = await makeStudent(fx, "miami", { name: "اتمسح" });
    await fx.db.update(students).set({ deletedAt: new Date() }).where(eq(students.id, gone.id));
    expect(await findStudentForCollect(fx.db, collector, miami, gone.code)).toEqual({
      kind: "refused",
      reason: "deleted",
      studentName: "اتمسح",
      currentCode: null,
    });
  });

  it("needs payments.add and one branch", async () => {
    const s = await makeStudent(fx, "miami");
    expect(await failure(findStudentForCollect(fx.db, viewer, miami, s.code))).toBeInstanceOf(ForbiddenError);
    const err = await failure(findStudentForCollect(fx.db, owner, all, s.code));
    expect(codeOf(err)).toBe("chooseBranch");
  });
});
