import type { PGlite } from "@electric-sql/pglite";
import { and, eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as schema from "@/db/schema";
import { activityLog, charges, enrollments, paymentAllocations, payments, refunds } from "@/db/schema";
import type { Db } from "@/db/types";
import { AppError, ForbiddenError, NotFoundError, ValidationError } from "@/lib/errors";
import type { Actor } from "@/server/actor";
import { collectContext, collectPayment } from "@/server/payments/collect";
import { adjustCharge, refundCredit, voidPayment, waiveCharge } from "@/server/payments/fixes";
import { applyCredit, readLedger } from "@/server/payments/ledger";
import type { CenterScope } from "@/server/scope";
import { endEnrollment } from "@/server/students/enrollments";
import { deleteStudent, setStudentActive } from "@/server/students/students";
import { createFixture, makeActor, makeGroup, makeStudent, type Fixture } from "../../helpers/fixtures";
import { testScope } from "../../helpers/scope";
import { closeTestDb } from "../../helpers/test-db";

// Fixing mistakes (spec §5.7): cancel a receipt, forgive or change a fee, refund credit.

let fx: Fixture;
let owner: Actor;
let collector: Actor;
let editor: Actor;
let deleter: Actor;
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
  editor = await makeActor(fx, {
    role: "staff",
    center: "miami",
    username: "medit",
    permissions: ["payments.view", "payments.edit"],
  });
  deleter = await makeActor(fx, {
    role: "staff",
    center: "miami",
    username: "mdelete",
    permissions: ["payments.view", "payments.delete"],
  });
  miami = await testScope(fx, fx.miamiId);
  seouf = await testScope(fx, fx.seoufId);
  all = await testScope(fx, "all");
});
afterAll(async () => {
  await closeTestDb(fx.db);
});

type Kid = { id: string; code: string; centerId: string; enrollmentId: string };

async function kid(): Promise<Kid> {
  const group = await makeGroup(fx, "miami", { monthlyFee: 6000 });
  const s = await makeStudent(fx, "miami");
  const [e] = await fx.db
    .insert(enrollments)
    .values({ centerId: fx.miamiId, studentId: s.id, groupId: group.id, startDate: "2026-09-01" })
    .returning();
  return { id: s.id, code: s.code, centerId: fx.miamiId, enrollmentId: e.id };
}

async function charge(k: Kid, period: string, amount: number) {
  const [row] = await fx.db
    .insert(charges)
    .values({
      centerId: k.centerId,
      studentId: k.id,
      kind: "monthly",
      enrollmentId: k.enrollmentId,
      period,
      amount,
      dueDate: `${period}-01`,
    })
    .returning();
  return row;
}

const collect = (k: Kid, amount: number, chargeIds?: string[]) =>
  collectPayment(fx.db, owner, miami, { studentId: k.id, amount, chargeIds }, NOW);

const ledgerOf = (k: Kid) => readLedger(fx.db, k.centerId, k.id, TODAY);

async function failure(p: Promise<unknown>): Promise<unknown> {
  try {
    await p;
  } catch (err) {
    return err;
  }
  throw new Error("expected a failure");
}

const codeOf = (err: unknown) => (err as AppError).payload.code;

async function logsOf(k: Kid, action: string) {
  return fx.db
    .select()
    .from(activityLog)
    .where(and(eq(activityLog.action, action), eq(activityLog.entityId, k.id)));
}

async function allocationCount(k: Kid) {
  const [row] = await fx.db
    .select({ n: sql<number>`count(*)`.mapWith(Number) })
    .from(paymentAllocations)
    .innerJoin(payments, eq(payments.id, paymentAllocations.paymentId))
    .where(eq(payments.studentId, k.id));
  return row.n;
}

/** The ledger, payments, allocations and refunds of a student: to check that nothing changed. */
async function snapshot(k: Kid) {
  return {
    ledger: await ledgerOf(k),
    payments: await fx.db.select().from(payments).where(eq(payments.studentId, k.id)),
    allocations: await allocationCount(k),
    refunds: await fx.db.select().from(refunds).where(eq(refunds.studentId, k.id)),
  };
}

async function expectReasonRefused(run: (reason: string) => Promise<unknown>) {
  for (const reason of ["", "    ", "x".repeat(201), 5 as unknown as string]) {
    const err = await failure(run(reason));
    expect(err).toBeInstanceOf(ValidationError);
    expect((err as ValidationError).fieldErrors?.reason).toBeDefined();
  }
}

describe("voidPayment", () => {
  it("its allocations stop counting, the fee reopens, and other credit is re-applied", async () => {
    const k = await kid();
    const nov = await charge(k, "2026-11", 6000);
    const dec = await charge(k, "2026-12", 6000);
    const a = await collect(k, 6000, [nov.id]);
    const b = await collect(k, 9000, [dec.id]); // Dec paid, 3000 credit
    const allocationsBefore = await allocationCount(k);

    await voidPayment(fx.db, deleter, miami, a.paymentId, "  اتكتب غلط  ", NOW);

    const [p] = await fx.db.select().from(payments).where(eq(payments.id, a.paymentId));
    expect(p).toMatchObject({ voidedBy: deleter.userId, voidReason: "اتكتب غلط" });
    expect(p.voidedAt?.getTime()).toBe(NOW.getTime());
    const ledger = await ledgerOf(k);
    expect(ledger.charges.map((c) => [c.id, c.paid, c.status])).toEqual([
      [nov.id, 3000, "partial"],
      [dec.id, 6000, "paid"],
    ]);
    expect(ledger).toMatchObject({ credit: 0, owes: 3000 });
    // The voided payment's rows stay; one new row from the re-applied credit.
    expect(await allocationCount(k)).toBe(allocationsBefore + 1);
    // Only collect writes receipt rows: the credit re-applied to Nov is not on B's receipt.
    const novRows = await fx.db
      .select({ paymentId: paymentAllocations.paymentId, amount: paymentAllocations.amount, onReceipt: paymentAllocations.onReceipt })
      .from(paymentAllocations)
      .where(eq(paymentAllocations.chargeId, nov.id));
    expect(novRows).toEqual(
      expect.arrayContaining([
        { paymentId: a.paymentId, amount: 6000, onReceipt: true },
        { paymentId: b.paymentId, amount: 3000, onReceipt: false },
      ]),
    );

    const logs = await logsOf(k, "payment.void");
    expect(logs).toHaveLength(1);
    expect(logs[0]).toMatchObject({ userId: deleter.userId, centerId: fx.miamiId });
    expect(logs[0].details).toMatchObject({ receiptNo: a.receiptNo, amount: 6000, reason: "اتكتب غلط" });

    const again = await failure(voidPayment(fx.db, deleter, miami, a.paymentId, "تاني", NOW));
    expect(again).toBeInstanceOf(ValidationError);
    expect(codeOf(again)).toBe("alreadyVoided");
    expect(await logsOf(k, "payment.void")).toHaveLength(1);
  });

  it("refused with refunded when its leftover was refunded: nothing changes (Review Focus)", async () => {
    const k = await kid();
    await charge(k, "2026-12", 6000);
    const p = await collect(k, 10000); // 4000 credit
    await refundCredit(fx.db, deleter, miami, k.id, 4000, "رجّعناله الباقي", NOW);
    const before = await snapshot(k);

    const err = await failure(voidPayment(fx.db, deleter, miami, p.paymentId, "غلط", NOW));
    expect(err).toBeInstanceOf(ValidationError);
    expect(codeOf(err)).toBe("refunded");
    expect(await snapshot(k)).toEqual(before);
    expect(await logsOf(k, "payment.void")).toHaveLength(0);
  });

  it("money that never went back can be cancelled: a refund comes off the oldest payment", async () => {
    const k = await kid();
    const first = await collect(k, 6000);
    await refundCredit(fx.db, deleter, miami, k.id, 6000, "رجّعناله", NOW);
    const second = await collect(k, 6000);
    const dec = await charge(k, "2026-12", 6000);
    await fx.db.transaction((tx) => applyCredit(tx, k.centerId, k.id));
    const rows = await fx.db.select().from(paymentAllocations).where(eq(paymentAllocations.chargeId, dec.id));
    expect(rows.map((r) => [r.paymentId, r.amount])).toEqual([[second.paymentId, 6000]]);

    // The first one's cash did go back: cancelling it would leave the refund uncovered.
    const before = await snapshot(k);
    expect(codeOf(await failure(voidPayment(fx.db, deleter, miami, first.paymentId, "غلط", NOW)))).toBe("refunded");
    expect(await snapshot(k)).toEqual(before);

    await voidPayment(fx.db, deleter, miami, second.paymentId, "غلط", NOW);
    expect(await ledgerOf(k)).toMatchObject({ credit: 0, owes: 6000 });
    expect(codeOf(await failure(voidPayment(fx.db, deleter, miami, first.paymentId, "غلط", NOW)))).toBe("refunded");
  });

  it("validates the reason (1–200 characters, trimmed); 200 with spaces around is fine", async () => {
    const k = await kid();
    const p = await collect(k, 1000);
    await expectReasonRefused((reason) => voidPayment(fx.db, deleter, miami, p.paymentId, reason, NOW));
    await voidPayment(fx.db, deleter, miami, p.paymentId, `  ${"x".repeat(200)}  `, NOW);
    const [row] = await fx.db.select().from(payments).where(eq(payments.id, p.paymentId));
    expect(row.voidReason).toBe("x".repeat(200));
  });

  it("needs payments.delete and one branch; another branch's or a malformed id is not found", async () => {
    const k = await kid();
    const p = await collect(k, 1000);
    for (const actor of [collector, editor]) {
      expect(await failure(voidPayment(fx.db, actor, miami, p.paymentId, "غلط", NOW))).toBeInstanceOf(ForbiddenError);
    }
    expect(codeOf(await failure(voidPayment(fx.db, owner, all, p.paymentId, "غلط", NOW)))).toBe("chooseBranch");
    expect(await failure(voidPayment(fx.db, owner, seouf, p.paymentId, "غلط", NOW))).toBeInstanceOf(NotFoundError);
    expect(await failure(voidPayment(fx.db, owner, miami, "nope", "غلط", NOW))).toBeInstanceOf(NotFoundError);
    expect(await failure(voidPayment(fx.db, owner, miami, crypto.randomUUID(), "غلط", NOW))).toBeInstanceOf(
      NotFoundError,
    );
    const [row] = await fx.db.select().from(payments).where(eq(payments.id, p.paymentId));
    expect(row.voidedAt).toBeNull();
  });
});

describe("waiveCharge", () => {
  it("forgives what is left; money paid stays allocated; logs the forgiven amount", async () => {
    const k = await kid();
    const dec = await charge(k, "2026-12", 6000);
    await collect(k, 2000);
    await waiveCharge(fx.db, editor, miami, dec.id, " سماح من المدير ", NOW);

    const [row] = await fx.db.select().from(charges).where(eq(charges.id, dec.id));
    expect(row).toMatchObject({ waivedBy: editor.userId, waiveReason: "سماح من المدير" });
    expect(row.waivedAt?.getTime()).toBe(NOW.getTime());
    const ledger = await ledgerOf(k);
    expect(ledger.charges[0]).toMatchObject({ paid: 2000, remaining: 0, status: "waived" });
    expect(ledger).toMatchObject({ owes: 0, credit: 0 });

    const logs = await logsOf(k, "charge.waive");
    expect(logs).toHaveLength(1);
    expect(logs[0]).toMatchObject({ userId: editor.userId, centerId: fx.miamiId });
    expect(logs[0].details).toMatchObject({ chargeId: dec.id, amount: 4000, reason: "سماح من المدير" });

    expect(codeOf(await failure(waiveCharge(fx.db, editor, miami, dec.id, "تاني", NOW)))).toBe("alreadyWaived");
  });

  it("a fully paid fee has nothing left to forgive", async () => {
    const k = await kid();
    const dec = await charge(k, "2026-12", 6000);
    await collect(k, 6000);
    const err = await failure(waiveCharge(fx.db, editor, miami, dec.id, "سماح", NOW));
    expect(err).toBeInstanceOf(ValidationError);
    expect(codeOf(err)).toBe("nothingLeft");
    const [row] = await fx.db.select().from(charges).where(eq(charges.id, dec.id));
    expect(row.waivedAt).toBeNull();
  });

  it("validates the reason; needs payments.edit and one branch; another branch's id is not found", async () => {
    const k = await kid();
    const dec = await charge(k, "2026-12", 6000);
    await expectReasonRefused((reason) => waiveCharge(fx.db, editor, miami, dec.id, reason, NOW));
    for (const actor of [collector, deleter]) {
      expect(await failure(waiveCharge(fx.db, actor, miami, dec.id, "سماح", NOW))).toBeInstanceOf(ForbiddenError);
    }
    expect(codeOf(await failure(waiveCharge(fx.db, owner, all, dec.id, "سماح", NOW)))).toBe("chooseBranch");
    expect(await failure(waiveCharge(fx.db, owner, seouf, dec.id, "سماح", NOW))).toBeInstanceOf(NotFoundError);
    expect(await failure(waiveCharge(fx.db, owner, miami, "nope", "سماح", NOW))).toBeInstanceOf(NotFoundError);
    expect((await ledgerOf(k)).charges[0].status).toBe("open");
    expect(await logsOf(k, "charge.waive")).toHaveLength(0);
  });
});

describe("adjustCharge", () => {
  it("lowers to what is paid but not below it; logs from and to", async () => {
    const k = await kid();
    const dec = await charge(k, "2026-12", 6000);
    await collect(k, 4000);
    const err = await failure(adjustCharge(fx.db, editor, miami, dec.id, 3999, "خصم"));
    expect(err).toBeInstanceOf(ValidationError);
    expect(codeOf(err)).toBe("belowPaid");

    await adjustCharge(fx.db, editor, miami, dec.id, 4000, " خصم أخوات ");
    expect((await ledgerOf(k)).charges[0]).toMatchObject({ amount: 4000, paid: 4000, status: "paid" });
    const logs = await logsOf(k, "charge.adjust");
    expect(logs).toHaveLength(1);
    expect(logs[0]).toMatchObject({ userId: editor.userId, centerId: fx.miamiId });
    expect(logs[0].details).toMatchObject({ chargeId: dec.id, from: 6000, to: 4000, reason: "خصم أخوات" });
  });

  it("marks the charge as having its own amount; the same amount marks nothing", async () => {
    const k = await kid();
    const dec = await charge(k, "2026-12", 6000);
    const marked = async () => (await fx.db.select().from(charges).where(eq(charges.id, dec.id)))[0].adjusted;
    await adjustCharge(fx.db, editor, miami, dec.id, 6000, "نفسه");
    expect(await marked()).toBe(false);
    await adjustCharge(fx.db, editor, miami, dec.id, 5000, "خصم");
    expect(await marked()).toBe(true);
  });

  it("raising it re-applies credit", async () => {
    const k = await kid();
    const dec = await charge(k, "2026-12", 6000);
    await collect(k, 7000); // Dec paid, 1000 credit
    await adjustCharge(fx.db, editor, miami, dec.id, 8000, "زيادة");
    const ledger = await ledgerOf(k);
    expect(ledger.charges[0]).toMatchObject({ amount: 8000, paid: 7000, remaining: 1000 });
    expect(ledger).toMatchObject({ credit: 0, owes: 1000 });
  });

  it("a forgiven fee can't change; amounts are 1..999999999 whole piasters; reason validated", async () => {
    const k = await kid();
    const dec = await charge(k, "2026-12", 6000);
    for (const amount of [0, -1, 1.5, 1_000_000_000]) {
      const err = await failure(adjustCharge(fx.db, editor, miami, dec.id, amount, "تعديل"));
      expect(err).toBeInstanceOf(ValidationError);
      expect((err as ValidationError).fieldErrors?.amount).toBeDefined();
    }
    await expectReasonRefused((reason) => adjustCharge(fx.db, editor, miami, dec.id, 5000, reason));
    await waiveCharge(fx.db, editor, miami, dec.id, "سماح", NOW);
    expect(codeOf(await failure(adjustCharge(fx.db, editor, miami, dec.id, 5000, "تعديل")))).toBe("alreadyWaived");
    expect((await ledgerOf(k)).charges[0].amount).toBe(6000);
  });

  it("needs payments.edit and one branch; another branch's id is not found", async () => {
    const k = await kid();
    const dec = await charge(k, "2026-12", 6000);
    for (const actor of [collector, deleter]) {
      expect(await failure(adjustCharge(fx.db, actor, miami, dec.id, 5000, "تعديل"))).toBeInstanceOf(ForbiddenError);
    }
    expect(codeOf(await failure(adjustCharge(fx.db, owner, all, dec.id, 5000, "تعديل")))).toBe("chooseBranch");
    expect(await failure(adjustCharge(fx.db, owner, seouf, dec.id, 5000, "تعديل"))).toBeInstanceOf(NotFoundError);
    expect(await failure(adjustCharge(fx.db, owner, miami, "nope", 5000, "تعديل"))).toBeInstanceOf(NotFoundError);
    expect((await ledgerOf(k)).charges[0].amount).toBe(6000);
  });
});

describe("refundCredit", () => {
  it("refunds up to the credit, never more; logs amount and reason", async () => {
    const k = await kid();
    await collect(k, 5000);
    const err = await failure(refundCredit(fx.db, deleter, miami, k.id, 5001, "رجوع", NOW));
    expect(err).toBeInstanceOf(ValidationError);
    expect(codeOf(err)).toBe("overCredit");

    await refundCredit(fx.db, deleter, miami, k.id, 2000, " ساب السنتر ", NOW);
    expect((await ledgerOf(k)).credit).toBe(3000);
    const [row] = await fx.db.select().from(refunds).where(eq(refunds.studentId, k.id));
    expect(row).toMatchObject({ centerId: fx.miamiId, amount: 2000, reason: "ساب السنتر", refundedBy: deleter.userId });
    expect(row.refundedAt.getTime()).toBe(NOW.getTime());
    const logs = await logsOf(k, "payment.refund");
    expect(logs).toHaveLength(1);
    expect(logs[0]).toMatchObject({ userId: deleter.userId, centerId: fx.miamiId });
    expect(logs[0].details).toMatchObject({ amount: 2000, reason: "ساب السنتر" });

    await refundCredit(fx.db, deleter, miami, k.id, 3000, "الباقي", NOW);
    expect((await ledgerOf(k)).credit).toBe(0);
    expect(codeOf(await failure(refundCredit(fx.db, deleter, miami, k.id, 1, "تاني", NOW)))).toBe("overCredit");
  });

  it("validates amount and reason; needs payments.delete and one branch; another branch's student is not found", async () => {
    const k = await kid();
    await collect(k, 5000);
    for (const amount of [0, -1, 1.5]) {
      const err = await failure(refundCredit(fx.db, deleter, miami, k.id, amount, "رجوع", NOW));
      expect((err as ValidationError).fieldErrors?.amount).toBeDefined();
    }
    await expectReasonRefused((reason) => refundCredit(fx.db, deleter, miami, k.id, 1000, reason, NOW));
    for (const actor of [collector, editor]) {
      expect(await failure(refundCredit(fx.db, actor, miami, k.id, 1000, "رجوع", NOW))).toBeInstanceOf(ForbiddenError);
    }
    expect(codeOf(await failure(refundCredit(fx.db, owner, all, k.id, 1000, "رجوع", NOW)))).toBe("chooseBranch");
    expect(await failure(refundCredit(fx.db, owner, seouf, k.id, 1000, "رجوع", NOW))).toBeInstanceOf(NotFoundError);
    expect(await failure(refundCredit(fx.db, owner, miami, "nope", 1000, "رجوع", NOW))).toBeInstanceOf(NotFoundError);
    expect((await ledgerOf(k)).credit).toBe(5000);
  });
});

describe("locks: the branch before the student (a new-term clean-up takes them in that order)", () => {
  // PGlite has one connection, so the deadlock itself can't happen here; the order is checked.
  async function firstLocks(run: (db: Db) => Promise<unknown>) {
    const locks: string[] = [];
    const { $client } = fx.db as unknown as { $client: PGlite };
    const logger = {
      logQuery: (text: string) => {
        const q = text.replace(/\s+/g, " ");
        if (/from "centers".*for key share/.test(q)) locks.push("branch");
        if (/from "students".*for update/.test(q)) locks.push("student");
      },
    };
    await run(drizzle($client, { schema, logger }) as unknown as Db);
    return locks.slice(0, 2);
  }

  it("in collect, in every fix, and where leaving gives credit back", async () => {
    const k = await kid();
    const dec = await charge(k, "2026-12", 6000);
    const p = await collect(k, 1000);
    const runs: Record<string, (db: Db) => Promise<unknown>> = {
      collect: (db) => collectPayment(db, owner, miami, { studentId: k.id, amount: 9000 }, NOW),
      context: (db) => collectContext(db, owner, miami, k.id, NOW),
      void: (db) => voidPayment(db, owner, miami, p.paymentId, "غلط", NOW),
      adjust: (db) => adjustCharge(db, owner, miami, dec.id, 7000, "تعديل"),
      refund: (db) => refundCredit(db, owner, miami, k.id, 1000, "رجوع", NOW),
      end: (db) => endEnrollment(db, owner, miami, k.enrollmentId, {}, NOW),
      deactivate: (db) => setStudentActive(db, owner, miami, k.id, false),
      delete: (db) => deleteStudent(db, owner, miami, k.id),
    };
    for (const [name, run] of Object.entries(runs)) expect(await firstLocks(run), name).toEqual(["branch", "student"]);
    const open = await charge(k, "2027-01", 6000);
    expect(await firstLocks((db) => waiveCharge(db, owner, miami, open.id, "سماح", NOW))).toEqual(["branch", "student"]);
  });
});
