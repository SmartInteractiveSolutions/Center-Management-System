import { and, desc, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { charges, enrollments, paymentAllocations, payments, refunds, students, termCleanups } from "@/db/schema";
import { NotFoundError } from "@/lib/errors";
import { applyCredit, lockStudent, owesByStudent, readLedger } from "@/server/payments/ledger";
import { createFixture, makeGroup, makeStudent, type Fixture } from "../../helpers/fixtures";
import { closeTestDb } from "../../helpers/test-db";

// The sums of spec §5.2 and the credit rule of §5.3, on rows inserted directly.

let fx: Fixture;
const TODAY = "2026-12-14";

beforeAll(async () => {
  fx = await createFixture();
});
afterAll(async () => {
  await closeTestDb(fx.db);
});

let receiptNo = 0;

type Branch = "miami" | "seouf";
const centerOf = (b: Branch) => (b === "miami" ? fx.miamiId : fx.seoufId);

/** A student with one enrolment (Dec 2026) in a fresh group; charges hang off that enrolment. */
async function studentWithEnrolment(branch: Branch = "miami") {
  const group = await makeGroup(fx, branch);
  const s = await makeStudent(fx, branch);
  const [e] = await fx.db
    .insert(enrollments)
    .values({ centerId: centerOf(branch), studentId: s.id, groupId: group.id, startDate: "2026-12-01" })
    .returning();
  return { ...s, enrollmentId: e.id, centerId: centerOf(branch) };
}

async function charge(
  s: { id: string; enrollmentId: string; centerId: string },
  over: { amount: number; period?: string; waived?: boolean; createdAt?: Date },
) {
  const period = over.period ?? "2026-12";
  const [row] = await fx.db
    .insert(charges)
    .values({
      centerId: s.centerId,
      studentId: s.id,
      kind: "monthly",
      enrollmentId: s.enrollmentId,
      period,
      amount: over.amount,
      dueDate: `${period}-01`,
      ...(over.waived ? { waivedAt: new Date(), waiveReason: "سماح" } : {}),
      ...(over.createdAt ? { createdAt: over.createdAt } : {}),
    })
    .returning();
  return row;
}

async function payment(s: { id: string; centerId: string }, amount: number, over: { voided?: boolean; receivedAt?: Date } = {}) {
  const [row] = await fx.db
    .insert(payments)
    .values({
      centerId: s.centerId,
      studentId: s.id,
      receiptNo: ++receiptNo,
      amount,
      owesAfter: 0,
      creditAfter: 0,
      ...(over.voided ? { voidedAt: new Date(), voidReason: "غلط" } : {}),
      ...(over.receivedAt ? { receivedAt: over.receivedAt } : {}),
    })
    .returning();
  return row;
}

async function allocate(s: { centerId: string }, paymentId: string, chargeId: string, amount: number) {
  await fx.db.insert(paymentAllocations).values({ centerId: s.centerId, paymentId, chargeId, amount });
}

async function refund(s: { id: string; centerId: string }, amount: number) {
  await fx.db.insert(refunds).values({ centerId: s.centerId, studentId: s.id, amount, reason: "رجوع" });
}

async function allocationsOf(chargeId: string) {
  return fx.db
    .select({ paymentId: paymentAllocations.paymentId, amount: paymentAllocations.amount })
    .from(paymentAllocations)
    .where(eq(paymentAllocations.chargeId, chargeId))
    .orderBy(desc(paymentAllocations.amount));
}

describe("readLedger sums (§5.2)", () => {
  it("counts only allocations of non-voided payments: 6000 with 2000 live and 4000 voided is partial, 4000 left", async () => {
    const s = await studentWithEnrolment();
    const c = await charge(s, { amount: 6000 });
    const live = await payment(s, 2000);
    const voided = await payment(s, 4000, { voided: true });
    await allocate(s, live.id, c.id, 2000);
    await allocate(s, voided.id, c.id, 4000);

    const ledger = await readLedger(fx.db, s.centerId, s.id, TODAY);
    expect(ledger.charges).toHaveLength(1);
    expect(ledger.charges[0]).toMatchObject({
      id: c.id,
      kind: "monthly",
      amount: 6000,
      paid: 2000,
      remaining: 4000,
      status: "partial",
      dueDate: "2026-12-01",
      due: true,
    });
    expect(ledger.charges[0].label.period).toBe("2026-12");
    expect(ledger.charges[0].label.title).toBeNull();
    expect(ledger.charges[0].label.groupName).toMatch(/مستوى .* – مادة .* – .* – .* – مدرس /);
    // The voided payment is not credit either.
    expect(ledger).toMatchObject({ credit: 0, dueNow: 4000, owes: 4000 });
  });

  it("a waived charge has remaining 0 and status waived, and is never owed", async () => {
    const s = await studentWithEnrolment();
    await charge(s, { amount: 6000, waived: true });
    const ledger = await readLedger(fx.db, s.centerId, s.id, TODAY);
    expect(ledger.charges[0]).toMatchObject({ paid: 0, remaining: 0, status: "waived" });
    expect(ledger).toMatchObject({ credit: 0, dueNow: 0, owes: 0 });
  });

  it("a fully allocated charge is paid; one with nothing paid is open", async () => {
    const s = await studentWithEnrolment();
    const paid = await charge(s, { amount: 5000, period: "2026-11" });
    await charge(s, { amount: 5000, period: "2026-12" });
    const p = await payment(s, 5000);
    await allocate(s, p.id, paid.id, 5000);
    const ledger = await readLedger(fx.db, s.centerId, s.id, TODAY);
    expect(ledger.charges.map((c) => [c.label.period, c.status, c.remaining])).toEqual([
      ["2026-11", "paid", 0],
      ["2026-12", "open", 5000],
    ]);
  });

  it("a refund lowers credit", async () => {
    const s = await studentWithEnrolment();
    await payment(s, 5000);
    expect((await readLedger(fx.db, s.centerId, s.id, TODAY)).credit).toBe(5000);
    await refund(s, 1500);
    expect((await readLedger(fx.db, s.centerId, s.id, TODAY)).credit).toBe(3500);
  });

  it("owes = max(0, dueNow − credit)", async () => {
    const s = await studentWithEnrolment();
    await charge(s, { amount: 6000 });
    await payment(s, 4000);
    expect(await readLedger(fx.db, s.centerId, s.id, TODAY)).toMatchObject({ credit: 4000, dueNow: 6000, owes: 2000 });
    await payment(s, 3000);
    expect(await readLedger(fx.db, s.centerId, s.id, TODAY)).toMatchObject({ credit: 7000, dueNow: 6000, owes: 0 });
  });

  it("a charge not due yet is listed but not in dueNow; charges come oldest due date then creation first", async () => {
    const s = await studentWithEnrolment();
    const jan = await charge(s, { amount: 3000, period: "2027-01" });
    const dec = await charge(s, { amount: 2000, period: "2026-12" });
    const ledger = await readLedger(fx.db, s.centerId, s.id, TODAY);
    expect(ledger.charges.map((c) => [c.id, c.due])).toEqual([
      [dec.id, true],
      [jan.id, false],
    ]);
    expect(ledger).toMatchObject({ dueNow: 2000, owes: 2000, credit: 0 });
    expect(typeof ledger.charges[0].createdAt).toBe("string");
  });
});

describe("applyCredit (§5.3)", () => {
  it("never spends refunded money: 10000 paid, 4000 left unallocated and refunded, a new charge gets 0", async () => {
    const s = await studentWithEnrolment();
    const nov = await charge(s, { amount: 6000, period: "2026-11" });
    const p = await payment(s, 10000);
    await allocate(s, p.id, nov.id, 6000);
    await refund(s, 4000);
    const dec = await charge(s, { amount: 5000, period: "2026-12" });

    expect(await fx.db.transaction((tx) => applyCredit(tx, s.centerId, s.id))).toBe(0);
    expect(await allocationsOf(dec.id)).toEqual([]);
    expect(await readLedger(fx.db, s.centerId, s.id, TODAY)).toMatchObject({ credit: 0, owes: 5000 });
  });

  it("pays open charges oldest first from the oldest payments, never more than the credit", async () => {
    const s = await studentWithEnrolment();
    const dec = await charge(s, { amount: 4000, period: "2026-12" });
    const nov = await charge(s, { amount: 3000, period: "2026-11" });
    const jan = await charge(s, { amount: 5000, period: "2027-01" });
    const older = await payment(s, 2000, { receivedAt: new Date("2026-10-01T10:00:00Z") });
    const newer = await payment(s, 6000, { receivedAt: new Date("2026-10-02T10:00:00Z") });
    await refund(s, 1000); // credit 7000 of 8000 unallocated

    expect(await fx.db.transaction((tx) => applyCredit(tx, s.centerId, s.id))).toBe(7000);
    // The refund came out of the oldest payment.
    expect(await allocationsOf(nov.id)).toEqual([
      { paymentId: newer.id, amount: 2000 },
      { paymentId: older.id, amount: 1000 },
    ]);
    expect(await allocationsOf(dec.id)).toEqual([{ paymentId: newer.id, amount: 4000 }]);
    expect(await allocationsOf(jan.id)).toEqual([]);
    const ledger = await readLedger(fx.db, s.centerId, s.id, TODAY);
    expect(ledger.credit).toBe(0);
    expect(ledger.charges.map((c) => c.status)).toEqual(["paid", "paid", "open"]);

    // Nothing left to spend: a second run allocates nothing.
    expect(await fx.db.transaction((tx) => applyCredit(tx, s.centerId, s.id))).toBe(0);
  });

  it("never updates an allocation row: a payment that already paid part of a fee gets a new row, off the receipt", async () => {
    const s = await studentWithEnrolment();
    const dec = await charge(s, { amount: 6000 });
    const p = await payment(s, 5000);
    await fx.db
      .insert(paymentAllocations)
      .values({ centerId: s.centerId, paymentId: p.id, chargeId: dec.id, amount: 2000, onReceipt: true });

    expect(await fx.db.transaction((tx) => applyCredit(tx, s.centerId, s.id))).toBe(3000);
    const rows = await fx.db
      .select({ amount: paymentAllocations.amount, onReceipt: paymentAllocations.onReceipt })
      .from(paymentAllocations)
      .where(eq(paymentAllocations.chargeId, dec.id))
      .orderBy(desc(paymentAllocations.amount));
    expect(rows).toEqual([
      { amount: 3000, onReceipt: false },
      { amount: 2000, onReceipt: true },
    ]);
    expect(await readLedger(fx.db, s.centerId, s.id, TODAY)).toMatchObject({ credit: 0, owes: 1000 });
  });

  it("skips waived charges and voided payments", async () => {
    const s = await studentWithEnrolment();
    await charge(s, { amount: 3000, period: "2026-11", waived: true });
    const dec = await charge(s, { amount: 3000, period: "2026-12" });
    await payment(s, 9000, { voided: true });
    const p = await payment(s, 1000);
    expect(await fx.db.transaction((tx) => applyCredit(tx, s.centerId, s.id))).toBe(1000);
    expect(await allocationsOf(dec.id)).toEqual([{ paymentId: p.id, amount: 1000 }]);
  });
});

describe("owesByStudent", () => {
  it("returns only the students who owe, filtered to the branch", async () => {
    const owing = await studentWithEnrolment();
    await charge(owing, { amount: 6000 });
    await payment(owing, 1000);
    const settled = await studentWithEnrolment();
    const c = await charge(settled, { amount: 6000 });
    const p = await payment(settled, 6000);
    await allocate(settled, p.id, c.id, 6000);
    const elsewhere = await studentWithEnrolment("seouf");
    await charge(elsewhere, { amount: 6000 });

    const ids = [owing.id, settled.id, elsewhere.id, "not-a-uuid"];
    const miami = await owesByStudent(fx.db, fx.miamiId, ids, TODAY);
    expect([...miami.entries()]).toEqual([[owing.id, 5000]]);
    const seouf = await owesByStudent(fx.db, fx.seoufId, ids, TODAY);
    expect([...seouf.entries()]).toEqual([[elsewhere.id, 6000]]);
    expect((await owesByStudent(fx.db, fx.miamiId, [], TODAY)).size).toBe(0);
  });

  it("a charge not due yet is not owed", async () => {
    const s = await studentWithEnrolment();
    await charge(s, { amount: 6000, period: "2027-01" });
    expect((await owesByStudent(fx.db, s.centerId, [s.id], TODAY)).size).toBe(0);
  });
});

describe("lockStudent", () => {
  it("locks a student of the branch and reports status, deletion and clean-up", async () => {
    const s = await makeStudent(fx, "miami");
    const [cleanup] = await fx.db
      .insert(termCleanups)
      .values({ centerId: fx.miamiId, purgeAfter: new Date(Date.now() + 7 * 864e5) })
      .returning();
    await fx.db.update(students).set({ cleanupId: cleanup.id, status: "inactive" }).where(eq(students.id, s.id));
    const row = await fx.db.transaction((tx) => lockStudent(tx, fx.miamiId, s.id));
    expect(row).toEqual({ id: s.id, status: "inactive", deletedAt: null, hidden: true });
  });

  it("is not found in another branch or for a malformed id", async () => {
    const s = await makeStudent(fx, "miami");
    await expect(fx.db.transaction((tx) => lockStudent(tx, fx.seoufId, s.id))).rejects.toBeInstanceOf(NotFoundError);
    await expect(fx.db.transaction((tx) => lockStudent(tx, fx.miamiId, "nope"))).rejects.toBeInstanceOf(NotFoundError);
    const [row] = await fx.db.select().from(students).where(and(eq(students.id, s.id)));
    expect(row.status).toBe("active");
  });
});
