import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { activityLog, charges, enrollments, payments, refunds, students, termCleanups } from "@/db/schema";
import type { Permission } from "@/lib/permissions";
import type { Actor } from "@/server/actor";
import { createFixture, makeActor, makeGroup, makeStudent, type Fixture } from "../../helpers/fixtures";
import { testScope } from "../../helpers/scope";
import { closeTestDb } from "../../helpers/test-db";

const h = vi.hoisted(() => ({
  fx: null as unknown as Fixture,
  actor: null as unknown as Actor,
  scope: "miami" as "all" | "miami",
}));

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/navigation", () => ({ unstable_rethrow: () => {} }));
vi.mock("@/server/log", () => ({ logServerError: vi.fn() }));
vi.mock("@/db/client", () => ({
  get db() {
    return h.fx.db;
  },
}));
// The real `authorize` and services run; only the session lookups are replaced.
vi.mock("@/server/session", () => ({
  getActor: async () => h.actor,
  getCenterScope: async () => testScope(h.fx, h.scope === "all" ? "all" : h.fx.miamiId),
  requireArea: async () => h.actor,
}));

import { revalidatePath } from "next/cache";
import {
  adjustChargeAction,
  collectPaymentAction,
  refundCreditAction,
  studentMoneyAction,
  voidPaymentAction,
  waiveChargeAction,
} from "@/app/[lang]/(admin)/admin/payments/actions";

// The profile tab's fixes (spec 2026-12-14-payments-design §5.7, §6): who may run each action.

let owner: Actor;
let seq = 0;
const staff = (permissions: Permission[]) =>
  makeActor(h.fx, { role: "staff", center: "miami", username: `fa.staff${++seq}`, permissions });

beforeAll(async () => {
  h.fx = await createFixture();
  owner = await makeActor(h.fx, { role: "owner", username: "fa.owner" });
});
afterAll(async () => {
  await closeTestDb(h.fx.db);
});
beforeEach(() => {
  h.scope = "miami";
  h.actor = owner;
  vi.clearAllMocks();
});

/** A student with two open fees and a receipt that is all credit. */
async function kid() {
  const group = await makeGroup(h.fx, "miami", { monthlyFee: 6000 });
  const s = await makeStudent(h.fx, "miami");
  const [e] = await h.fx.db
    .insert(enrollments)
    // Over already, so reading the money never creates a fee for the month the test runs in.
    .values({ centerId: h.fx.miamiId, studentId: s.id, groupId: group.id, startDate: "2025-09-01", endDate: "2025-12-01" })
    .returning();
  const rows = await h.fx.db
    .insert(charges)
    .values(
      ["2025-10", "2025-11"].map((period) => ({
        centerId: h.fx.miamiId,
        studentId: s.id,
        kind: "monthly" as const,
        enrollmentId: e.id,
        period,
        amount: 6000,
        dueDate: `${period}-01`,
      })),
    )
    .returning();
  h.actor = owner;
  const paid = await collectPaymentAction({ studentId: s.id, amount: 3000, chargeIds: [] });
  if (!paid.ok) throw new Error("setup");
  vi.mocked(revalidatePath).mockClear();
  return { id: s.id, waive: rows[0].id, adjust: rows[1].id, paymentId: paid.data.paymentId };
}

const studentMoney = async (id: string) => {
  const res = await studentMoneyAction(id);
  if (!res.ok) throw new Error("read");
  return res.data.ledger.charges;
};

const run = async (k: Awaited<ReturnType<typeof kid>>) => ({
  waive: (await waiveChargeAction(k.waive, "ظروف")).ok,
  adjust: (await adjustChargeAction(k.adjust, 5000, "خصم")).ok,
  refund: (await refundCreditAction(k.id, 500, "مسافر")).ok,
  void: (await voidPaymentAction(k.paymentId, "غلطة")).ok,
  read: (await studentMoneyAction(k.id)).ok,
});

describe("the fix actions", () => {
  it.each<[string, Permission[], Awaited<ReturnType<typeof run>>]>([
    ["payments.view", ["payments.view"], { waive: false, adjust: false, refund: false, void: false, read: true }],
    ["payments.add", ["payments.view", "payments.add"], { waive: false, adjust: false, refund: false, void: false, read: true }],
    ["payments.edit", ["payments.view", "payments.edit"], { waive: true, adjust: true, refund: false, void: false, read: true }],
    // The refund leaves the receipt's money part given back, so cancelling it is refused (§5.7).
    ["payments.delete", ["payments.view", "payments.delete"], { waive: false, adjust: false, refund: true, void: false, read: true }],
    ["students.view only", ["students.view"], { waive: false, adjust: false, refund: false, void: false, read: false }],
  ])("%s: what may run", async (_, permissions, expected) => {
    const k = await kid();
    h.actor = await staff(permissions);
    expect(await run(k)).toEqual(expected);
  });

  it("payments.delete cancels a receipt, and the admin pages are read again", async () => {
    const k = await kid();
    h.actor = await staff(["payments.view", "payments.delete"]);
    expect(await voidPaymentAction(k.paymentId, "غلطة")).toEqual({ ok: true, data: undefined });
    expect(revalidatePath).toHaveBeenCalled();
    const [p] = await h.fx.db.select().from(payments).where(eq(payments.id, k.paymentId));
    expect(p).toMatchObject({ voidReason: "غلطة", voidedBy: h.actor.userId });
    expect(await voidPaymentAction(k.paymentId, "تاني")).toMatchObject({ ok: false, error: { code: "alreadyVoided" } });
  });

  it("forgiving answers with the amount really forgiven", async () => {
    const k = await kid();
    // Part of the fee is paid after the dialog would have opened.
    const paid = await collectPaymentAction({ studentId: k.id, amount: 2000, chargeIds: [k.waive] });
    expect(paid.ok).toBe(true);
    const [{ paid: before }] = (await studentMoney(k.id)).filter((c) => c.id === k.waive);
    expect(before).toBeGreaterThan(0);
    expect(await waiveChargeAction(k.waive, "ظروف")).toEqual({ ok: true, data: 6000 - before });
  });

  it("a student hidden by a clean-up: every fix is not found and writes nothing; a deleted one is still fixed", async () => {
    const k = await kid();
    const [cleanup] = await h.fx.db
      .insert(termCleanups)
      .values({ centerId: h.fx.miamiId, purgeAfter: new Date(Date.now() + 7 * 864e5) })
      .returning();
    const hide = (cleanupId: string | null) =>
      h.fx.db.update(students).set({ cleanupId }).where(eq(students.id, k.id));
    const rows = async () => ({
      charges: await h.fx.db.select().from(charges).where(eq(charges.studentId, k.id)).orderBy(charges.id),
      payments: await h.fx.db.select().from(payments).where(eq(payments.studentId, k.id)),
      refunds: await h.fx.db.select().from(refunds).where(eq(refunds.studentId, k.id)),
      logs: (await h.fx.db.select().from(activityLog).where(eq(activityLog.entityId, k.id))).length,
    });
    await hide(cleanup.id);
    const before = await rows();
    const fixes: [string, () => Promise<unknown>][] = [
      ["void", () => voidPaymentAction(k.paymentId, "غلطة")],
      ["waive", () => waiveChargeAction(k.waive, "ظروف")],
      ["adjust", () => adjustChargeAction(k.adjust, 5000, "خصم")],
      ["refund", () => refundCreditAction(k.id, 500, "مسافر")],
    ];
    for (const [name, fix] of fixes) {
      expect(await fix(), name).toMatchObject({ ok: false, error: { code: "notFound" } });
    }
    expect(await rows()).toEqual(before);

    await hide(null);
    await h.fx.db.update(students).set({ deletedAt: new Date() }).where(eq(students.id, k.id));
    expect(await run(k)).toEqual({ waive: true, adjust: true, refund: true, void: false, read: true });
  });

  it("reading revalidates nothing", async () => {
    const k = await kid();
    expect(await studentMoneyAction(k.id)).toMatchObject({ ok: true, data: { ledger: { owes: 9000, credit: 3000 } } });
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  it("«All branches» may read but not fix", async () => {
    const k = await kid();
    h.scope = "all";
    expect(await run(k)).toEqual({ waive: false, adjust: false, refund: false, void: false, read: true });
    expect(await waiveChargeAction(k.waive, "ظروف")).toMatchObject({ error: { code: "chooseBranch" } });
  });

  it("malformed ids are not found; nothing is written", async () => {
    for (const res of [
      await voidPaymentAction("x", "سبب"),
      await waiveChargeAction("x", "سبب"),
      await adjustChargeAction("x", 100, "سبب"),
      await refundCreditAction("x", 100, "سبب"),
      await studentMoneyAction("x"),
    ]) {
      expect(res).toMatchObject({ ok: false, error: { code: "notFound" } });
    }
    expect((await h.fx.db.select().from(refunds)).every((r) => r.amount === 500)).toBe(true);
  });
});
