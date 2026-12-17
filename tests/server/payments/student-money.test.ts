import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { charges, enrollments, students, termCleanups } from "@/db/schema";
import { ForbiddenError, NotFoundError } from "@/lib/errors";
import type { Actor } from "@/server/actor";
import { collectPayment } from "@/server/payments/collect";
import { refundCredit, voidPayment, waiveCharge } from "@/server/payments/fixes";
import { studentMoney } from "@/server/payments/student-money";
import type { CenterScope } from "@/server/scope";
import { createFixture, makeActor, makeGroup, makeStudent, type Fixture } from "../../helpers/fixtures";
import { testScope } from "../../helpers/scope";
import { closeTestDb } from "../../helpers/test-db";

// The profile's «المدفوعات» tab (spec 2026-12-14-payments-design §5.9): the ledger newest first,
// the receipts with the cancelled ones, the refunds; who may read it, and from where.

let fx: Fixture;
let owner: Actor;
let viewer: Actor;
let outsider: Actor;
let miami: CenterScope;
let seouf: CenterScope;
let all: CenterScope;

/** 2026-12-14 10:00 in Cairo. */
const NOW = new Date("2026-12-14T08:00:00Z");
const at = (minutes: number) => new Date(NOW.getTime() + minutes * 60_000);

beforeAll(async () => {
  fx = await createFixture();
  owner = await makeActor(fx, { role: "owner", username: "owner1" });
  viewer = await makeActor(fx, { role: "staff", center: "miami", username: "mview", permissions: ["payments.view"] });
  outsider = await makeActor(fx, {
    role: "staff",
    center: "miami",
    username: "mnone",
    permissions: ["students.view", "attendance.view"],
  });
  miami = await testScope(fx, fx.miamiId);
  seouf = await testScope(fx, fx.seoufId);
  all = await testScope(fx, "all");
});
afterAll(async () => {
  await closeTestDb(fx.db);
});

/** A Miami student enrolled since September in a 60-pound group, with no fee created yet. */
async function kid() {
  const group = await makeGroup(fx, "miami", { monthlyFee: 6000 });
  const s = await makeStudent(fx, "miami");
  const [e] = await fx.db
    .insert(enrollments)
    .values({ centerId: fx.miamiId, studentId: s.id, groupId: group.id, startDate: "2026-09-01" })
    .returning();
  return { id: s.id, enrollmentId: e.id };
}

async function charge(k: { id: string; enrollmentId: string }, period: string) {
  const [row] = await fx.db
    .insert(charges)
    .values({
      centerId: fx.miamiId,
      studentId: k.id,
      kind: "monthly",
      enrollmentId: k.enrollmentId,
      period,
      amount: 6000,
      dueDate: `${period}-01`,
    })
    .returning();
  return row;
}

async function hide(studentId: string) {
  const [cleanup] = await fx.db
    .insert(termCleanups)
    .values({ centerId: fx.miamiId, purgeAfter: new Date(Date.now() + 60_000) })
    .returning({ id: termCleanups.id });
  await fx.db.update(students).set({ cleanupId: cleanup.id }).where(eq(students.id, studentId));
}

const failure = (p: Promise<unknown>) =>
  p.then(
    () => {
      throw new Error("expected a failure");
    },
    (e: unknown) => e,
  );

describe("studentMoney", () => {
  it("lists the fees newest first with their status, the receipts (cancelled ones marked) and the refunds", async () => {
    const k = await kid();
    const sep = await charge(k, "2026-09");
    await charge(k, "2026-10");
    await charge(k, "2026-11");
    await charge(k, "2026-12");
    await charge(k, "2027-01");
    await waiveCharge(fx.db, owner, miami, sep.id, "ظروف", NOW);
    const cancelled = await collectPayment(fx.db, owner, miami, { studentId: k.id, amount: 2000 }, at(1));
    await voidPayment(fx.db, owner, miami, cancelled.paymentId, "غلطة", at(2));
    const kept = await collectPayment(fx.db, owner, miami, { studentId: k.id, amount: 9000 }, at(3));

    const m = await studentMoney(fx.db, viewer, miami, k.id, at(4));
    expect(m.ledger.charges.map((c) => [c.label.period, c.status, c.paid, c.due])).toEqual([
      ["2027-01", "open", 0, false],
      ["2026-12", "open", 0, true],
      ["2026-11", "partial", 3000, true],
      ["2026-10", "paid", 6000, true],
      ["2026-09", "waived", 0, true],
    ]);
    expect(m.ledger).toMatchObject({ owes: 9000, dueNow: 9000, credit: 0 });
    expect(m.receipts).toEqual([
      { paymentId: kept.paymentId, receiptNo: kept.receiptNo, receivedAt: at(3).toISOString(), amount: 9000, receivedBy: "owner1", voided: false },
      { paymentId: cancelled.paymentId, receiptNo: cancelled.receiptNo, receivedAt: at(1).toISOString(), amount: 2000, receivedBy: "owner1", voided: true },
    ]);
    expect(m.refunds).toEqual([]);
  });

  it("lists the refunds, newest first, and the credit left", async () => {
    const k = await kid();
    await collectPayment(fx.db, owner, miami, { studentId: k.id, amount: 10_000 }, NOW);
    await refundCredit(fx.db, owner, miami, k.id, 1000, "مسافر", at(1));
    await refundCredit(fx.db, owner, miami, k.id, 500, "باقي", at(2));
    const m = await studentMoney(fx.db, viewer, miami, k.id, at(3));
    expect(m.refunds).toEqual([
      { amount: 500, reason: "باقي", at: at(2).toISOString(), by: "owner1" },
      { amount: 1000, reason: "مسافر", at: at(1).toISOString(), by: "owner1" },
    ]);
    // December's fee was created by this read and paid from the credit.
    expect(m.ledger).toMatchObject({ owes: 0, credit: 2500 });
  });

  it("creates this month's fee first in a one-branch scope, once; «All branches» only reads", async () => {
    const k = await kid();
    expect((await studentMoney(fx.db, owner, all, k.id, NOW)).ledger.charges).toEqual([]);
    const first = await studentMoney(fx.db, viewer, miami, k.id, NOW);
    expect(first.ledger.charges.map((c) => c.label.period)).toEqual(["2026-12"]);
    expect(first.ledger.owes).toBe(6000);
    expect(await studentMoney(fx.db, viewer, miami, k.id, NOW)).toEqual(first);
    expect(await studentMoney(fx.db, owner, all, k.id, NOW)).toEqual(first);
  });

  it("a deleted student's money still shows", async () => {
    const k = await kid();
    await charge(k, "2026-11");
    await fx.db.update(students).set({ deletedAt: new Date() }).where(eq(students.id, k.id));
    const m = await studentMoney(fx.db, viewer, miami, k.id, NOW);
    expect(m.ledger.charges.map((c) => c.label.period)).toEqual(["2026-11"]);
  });

  it("needs payments.view; a hidden, another branch's or a malformed student is not found", async () => {
    const k = await kid();
    expect(await failure(studentMoney(fx.db, outsider, miami, k.id, NOW))).toBeInstanceOf(ForbiddenError);
    expect(await failure(studentMoney(fx.db, owner, seouf, k.id, NOW))).toBeInstanceOf(NotFoundError);
    expect(await failure(studentMoney(fx.db, owner, miami, "nope", NOW))).toBeInstanceOf(NotFoundError);
    await hide(k.id);
    for (const scope of [miami, all]) {
      expect(await failure(studentMoney(fx.db, owner, scope, k.id, NOW))).toBeInstanceOf(NotFoundError);
    }
    expect(await fx.db.select().from(charges).where(eq(charges.studentId, k.id))).toEqual([]);
  });
});
