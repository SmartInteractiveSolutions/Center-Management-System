import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  charges,
  enrollments,
  groups,
  paymentAllocations,
  paymentRequirements,
  paymentRequirementStudents,
  payments,
  receiptCounters,
  refunds,
  studentCards,
  students,
} from "@/db/schema";
import { createFixture, makeGroup, makeStudent, type Fixture } from "../helpers/fixtures";
import { closeTestDb } from "../helpers/test-db";

function pgError(err: unknown): { code?: string; constraint?: string } {
  let cur: unknown = err;
  while (cur && typeof cur === "object") {
    const e = cur as { code?: unknown; constraint?: unknown; cause?: unknown };
    if (typeof e.code === "string" && /^[0-9A-Z]{5}$/.test(e.code)) {
      return { code: e.code, constraint: typeof e.constraint === "string" ? e.constraint : undefined };
    }
    cur = e.cause;
  }
  return {};
}

async function failure(p: PromiseLike<unknown>): Promise<{ code?: string; constraint?: string } | null> {
  try {
    await p;
  } catch (err) {
    return pgError(err);
  }
  return null;
}

describe("payments schema", () => {
  let fx: Fixture;
  beforeAll(async () => {
    fx = await createFixture();
  });
  afterAll(async () => {
    await closeTestDb(fx.db);
  });

  async function enrol(studentId: string, groupId: string) {
    const [row] = await fx.db
      .insert(enrollments)
      .values({ centerId: fx.miamiId, studentId, groupId, startDate: "2026-12-01" })
      .returning();
    return row;
  }

  async function requirement(over: Partial<typeof paymentRequirements.$inferInsert> = {}) {
    const [row] = await fx.db
      .insert(paymentRequirements)
      .values({
        centerId: fx.miamiId,
        title: "كتاب",
        amount: 5000,
        optional: false,
        target: "students",
        dueDate: "2026-12-14",
        ...over,
      })
      .returning();
    return row;
  }

  async function payment(studentId: string, receiptNo: number, over: Partial<typeof payments.$inferInsert> = {}) {
    const [row] = await fx.db
      .insert(payments)
      .values({
        centerId: fx.miamiId,
        studentId,
        receiptNo,
        amount: 10000,
        owesAfter: 0,
        creditAfter: 0,
        ...over,
      })
      .returning();
    return row;
  }

  async function monthly(studentId: string, enrollmentId: string, period = "2026-12", amount = 20000) {
    const [row] = await fx.db
      .insert(charges)
      .values({
        centerId: fx.miamiId,
        studentId,
        kind: "monthly",
        enrollmentId,
        period,
        amount,
        dueDate: `${period}-01`,
      })
      .returning();
    return row;
  }

  it("accepts a monthly charge and a requirement charge", async () => {
    const g = await makeGroup(fx, "miami");
    const s = await makeStudent(fx, "miami");
    const e = await enrol(s.id, g.id);
    await monthly(s.id, e.id);
    const r = await requirement();
    await fx.db.insert(charges).values({
      centerId: fx.miamiId,
      studentId: s.id,
      kind: "requirement",
      requirementId: r.id,
      amount: 5000,
      dueDate: "2026-12-14",
    });
  });

  it("refuses a monthly charge without a period, or with a requirement", async () => {
    const g = await makeGroup(fx, "miami");
    const s = await makeStudent(fx, "miami");
    const e = await enrol(s.id, g.id);
    const r = await requirement();
    const base = { centerId: fx.miamiId, studentId: s.id, amount: 100, dueDate: "2026-12-01" };
    const noPeriod = await failure(
      fx.db.insert(charges).values({ ...base, kind: "monthly", enrollmentId: e.id }),
    );
    expect(noPeriod?.constraint).toBe("charges_kind_check");
    const withRequirement = await failure(
      fx.db
        .insert(charges)
        .values({ ...base, kind: "monthly", enrollmentId: e.id, period: "2026-12", requirementId: r.id }),
    );
    expect(withRequirement?.constraint).toBe("charges_kind_check");
    const noEnrollment = await failure(
      fx.db.insert(charges).values({ ...base, kind: "monthly", period: "2026-12" }),
    );
    expect(noEnrollment?.constraint).toBe("charges_kind_check");
    const requirementWithPeriod = await failure(
      fx.db
        .insert(charges)
        .values({ ...base, kind: "requirement", requirementId: r.id, period: "2026-12" }),
    );
    expect(requirementWithPeriod?.constraint).toBe("charges_kind_check");
  });

  it("refuses a malformed period", async () => {
    const g = await makeGroup(fx, "miami");
    const s = await makeStudent(fx, "miami");
    const e = await enrol(s.id, g.id);
    const err = await failure(
      fx.db.insert(charges).values({
        centerId: fx.miamiId,
        studentId: s.id,
        kind: "monthly",
        enrollmentId: e.id,
        period: "2026-13",
        amount: 100,
        dueDate: "2026-12-01",
      }),
    );
    expect(err?.constraint).toBe("charges_period_format_check");
  });

  it("allows one monthly charge per enrolment and period", async () => {
    const g = await makeGroup(fx, "miami");
    const s = await makeStudent(fx, "miami");
    const e = await enrol(s.id, g.id);
    await monthly(s.id, e.id, "2026-12");
    const err = await failure(monthly(s.id, e.id, "2026-12"));
    expect(err?.code).toBe("23505");
    expect(err?.constraint).toBe("charges_enrollment_period_unique");
    await monthly(s.id, e.id, "2027-01");
  });

  it("allows one charge per requirement and student", async () => {
    const s = await makeStudent(fx, "miami");
    const r = await requirement();
    const row = {
      centerId: fx.miamiId,
      studentId: s.id,
      kind: "requirement" as const,
      requirementId: r.id,
      amount: 100,
      dueDate: "2026-12-14",
    };
    await fx.db.insert(charges).values(row);
    const err = await failure(fx.db.insert(charges).values(row));
    expect(err?.code).toBe("23505");
    expect(err?.constraint).toBe("charges_requirement_student_unique");
  });

  it("refuses an amount of 0 on charges, payments, allocations and refunds", async () => {
    const g = await makeGroup(fx, "miami");
    const s = await makeStudent(fx, "miami");
    const e = await enrol(s.id, g.id);
    expect((await failure(monthly(s.id, e.id, "2026-12", 0)))?.constraint).toBe("charges_amount_check");
    expect((await failure(payment(s.id, 1, { amount: 0 })))?.constraint).toBe("payments_amount_check");
    const c = await monthly(s.id, e.id);
    const p = await payment(s.id, 2);
    const alloc = await failure(
      fx.db.insert(paymentAllocations).values({ centerId: fx.miamiId, paymentId: p.id, chargeId: c.id, amount: 0 }),
    );
    expect(alloc?.constraint).toBe("payment_allocations_amount_check");
    const refund = await failure(
      fx.db
        .insert(refunds)
        .values({ centerId: fx.miamiId, studentId: s.id, amount: 0, reason: "x" }),
    );
    expect(refund?.constraint).toBe("refunds_amount_check");
  });

  it("refuses negative snapshots on a payment", async () => {
    const s = await makeStudent(fx, "miami");
    expect((await failure(payment(s.id, 1, { owesAfter: -1 })))?.constraint).toBe("payments_owes_after_check");
    expect((await failure(payment(s.id, 2, { creditAfter: -1 })))?.constraint).toBe("payments_credit_after_check");
  });

  it("refuses a charge whose student is in another center", async () => {
    const g = await makeGroup(fx, "miami");
    const s = await makeStudent(fx, "miami");
    const e = await enrol(s.id, g.id);
    const other = await makeStudent(fx, "seouf");
    const err = await failure(
      fx.db.insert(charges).values({
        centerId: fx.miamiId,
        studentId: other.id,
        kind: "monthly",
        enrollmentId: e.id,
        period: "2026-12",
        amount: 100,
        dueDate: "2026-12-01",
      }),
    );
    expect(err?.code).toBe("23503");
    expect(err?.constraint).toBe("charges_student_fk");
  });

  it("refuses a waiver with only some of its three columns", async () => {
    const g = await makeGroup(fx, "miami");
    const s = await makeStudent(fx, "miami");
    const e = await enrol(s.id, g.id);
    const c = await monthly(s.id, e.id);
    const err = await failure(
      fx.db.update(charges).set({ waivedAt: new Date() }).where(eq(charges.id, c.id)),
    );
    expect(err?.constraint).toBe("charges_waived_check");
    await fx.db
      .update(charges)
      .set({ waivedAt: new Date(), waivedBy: fx.developer.userId, waiveReason: "سبب" })
      .where(eq(charges.id, c.id));
  });

  it("allows several allocation rows of one payment to one charge (rows are never updated)", async () => {
    const g = await makeGroup(fx, "miami");
    const s = await makeStudent(fx, "miami");
    const e = await enrol(s.id, g.id);
    const c = await monthly(s.id, e.id);
    const p = await payment(s.id, 1);
    await fx.db
      .insert(paymentAllocations)
      .values({ centerId: fx.miamiId, paymentId: p.id, chargeId: c.id, amount: 100, onReceipt: true });
    await fx.db
      .insert(paymentAllocations)
      .values({ centerId: fx.miamiId, paymentId: p.id, chargeId: c.id, amount: 100 });
    const rows = await fx.db.select().from(paymentAllocations).where(eq(paymentAllocations.paymentId, p.id));
    expect(rows.map((r) => [r.amount, r.onReceipt]).sort()).toEqual([
      [100, false],
      [100, true],
    ]);
  });

  it("an allocation is not on the receipt unless said so", async () => {
    const g = await makeGroup(fx, "miami");
    const s = await makeStudent(fx, "miami");
    const e = await enrol(s.id, g.id);
    const c = await monthly(s.id, e.id);
    const p = await payment(s.id, 901);
    const [row] = await fx.db
      .insert(paymentAllocations)
      .values({ centerId: fx.miamiId, paymentId: p.id, chargeId: c.id, amount: 100 })
      .returning();
    expect(row.onReceipt).toBe(false);
  });

  it("numbers receipts per center", async () => {
    const s = await makeStudent(fx, "miami");
    const t = await makeStudent(fx, "seouf");
    await payment(s.id, 7);
    const dup = await failure(payment(s.id, 7));
    expect(dup?.code).toBe("23505");
    expect(dup?.constraint).toBe("payments_center_receipt_unique");
    await fx.db
      .insert(payments)
      .values({ centerId: fx.seoufId, studentId: t.id, receiptNo: 7, amount: 100, owesAfter: 0, creditAfter: 0 });
  });

  it("refuses a cancelled payment without all three void columns", async () => {
    const s = await makeStudent(fx, "miami");
    const err = await failure(payment(s.id, 1, { voidedAt: new Date() }));
    expect(err?.constraint).toBe("payments_voided_check");
    const err2 = await failure(
      payment(s.id, 2, { voidedAt: new Date(), voidedBy: fx.developer.userId }),
    );
    expect(err2?.constraint).toBe("payments_voided_check");
    await payment(s.id, 3, { voidedAt: new Date(), voidedBy: fx.developer.userId, voidReason: "غلط" });
  });

  it("keeps one counter row per center", async () => {
    await fx.db.insert(receiptCounters).values({ centerId: fx.miamiId, lastNo: 3 });
    const dup = await failure(fx.db.insert(receiptCounters).values({ centerId: fx.miamiId, lastNo: 4 }));
    expect(dup?.code).toBe("23505");
  });

  it("checks a requirement's target against its group and level", async () => {
    const g = await makeGroup(fx, "miami");
    const noGroup = await failure(requirement({ target: "group" }));
    expect(noGroup?.constraint).toBe("payment_requirements_target_check");
    const noLevel = await failure(requirement({ target: "level" }));
    expect(noLevel?.constraint).toBe("payment_requirements_target_check");
    const both = await failure(requirement({ target: "group", groupId: g.id, levelId: g.levelId }));
    expect(both?.constraint).toBe("payment_requirements_target_check");
    const stray = await failure(requirement({ target: "students", groupId: g.id }));
    expect(stray?.constraint).toBe("payment_requirements_target_check");
    await requirement({ target: "group", groupId: g.id });
    await requirement({ target: "level", levelId: g.levelId });
    expect((await failure(requirement({ amount: 0 })))?.constraint).toBe("payment_requirements_amount_check");
  });

  it("refuses a requirement whose group is in another center", async () => {
    const g = await makeGroup(fx, "seouf");
    const err = await failure(requirement({ target: "group", groupId: g.id }));
    expect(err?.code).toBe("23503");
    expect(err?.constraint).toBe("payment_requirements_group_fk");
  });

  it("allows a student once per requirement", async () => {
    const s = await makeStudent(fx, "miami");
    const r = await requirement();
    const row = { centerId: fx.miamiId, requirementId: r.id, studentId: s.id };
    await fx.db.insert(paymentRequirementStudents).values(row);
    const err = await failure(fx.db.insert(paymentRequirementStudents).values(row));
    expect(err?.constraint).toBe("payment_requirement_students_unique");
  });

  it("cascades a student's money rows when the student is deleted", async () => {
    const g = await makeGroup(fx, "miami");
    const s = await makeStudent(fx, "miami");
    const e = await enrol(s.id, g.id);
    const c = await monthly(s.id, e.id);
    const p = await payment(s.id, 50);
    await fx.db
      .insert(paymentAllocations)
      .values({ centerId: fx.miamiId, paymentId: p.id, chargeId: c.id, amount: 100 });
    await fx.db.insert(refunds).values({ centerId: fx.miamiId, studentId: s.id, amount: 10, reason: "x" });
    const r = await requirement();
    await fx.db.insert(paymentRequirementStudents).values({ centerId: fx.miamiId, requirementId: r.id, studentId: s.id });

    await fx.db.delete(studentCards).where(eq(studentCards.studentId, s.id));
    await fx.db.delete(enrollments).where(eq(enrollments.studentId, s.id));
    await fx.db.delete(students).where(eq(students.id, s.id));

    expect(await fx.db.select().from(charges).where(eq(charges.studentId, s.id))).toHaveLength(0);
    expect(await fx.db.select().from(payments).where(eq(payments.studentId, s.id))).toHaveLength(0);
    expect(await fx.db.select().from(refunds).where(eq(refunds.studentId, s.id))).toHaveLength(0);
    expect(await fx.db.select().from(paymentAllocations).where(eq(paymentAllocations.paymentId, p.id))).toHaveLength(0);
    expect(
      await fx.db.select().from(paymentRequirementStudents).where(eq(paymentRequirementStudents.studentId, s.id)),
    ).toHaveLength(0);
  });

  it("refuses to delete a group or level that has a requirement", async () => {
    const g = await makeGroup(fx, "miami");
    await requirement({ target: "group", groupId: g.id });
    const err = await failure(fx.db.delete(groups).where(eq(groups.id, g.id)));
    expect(err?.code).toBe("23001");
  });
});
