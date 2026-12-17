import { and, eq, isNull, sql, type SQL } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { enrollments, payments } from "@/db/schema";
import { ValidationError } from "@/lib/errors";
import { addPeriods, periodDueDate } from "@/lib/payments/period";
import type { Actor } from "@/server/actor";
import { collectPayment } from "@/server/payments/collect";
import { adjustCharge, refundCredit, voidPayment, waiveCharge } from "@/server/payments/fixes";
import { readLedger } from "@/server/payments/ledger";
import { ensureMonthlyCharges } from "@/server/payments/monthly";
import type { CenterScope } from "@/server/scope";
import { endEnrollment, enrollStudent } from "@/server/students/enrollments";
import { createFixture, makeActor, makeGroup, makeStudent, type Fixture } from "../../helpers/fixtures";
import { testScope } from "../../helpers/scope";
import { closeTestDb } from "../../helpers/test-db";

// The reconciliation invariant of spec §5.2 over a seeded random sequence of money writes:
// after every step, Σ non-voided payments = Σ their allocations + Σ credits + Σ refunds,
// every credit is ≥ 0, and no fee's non-voided allocations exceed its amount.

/** mulberry32: a small fixed-seed PRNG, so the sequence is the same on every run. */
function prng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

let fx: Fixture;
let owner: Actor;
let miami: CenterScope;

beforeAll(async () => {
  fx = await createFixture();
  owner = await makeActor(fx, { role: "owner", username: "owner1" });
  miami = await testScope(fx, fx.miamiId);
});
afterAll(async () => {
  await closeTestDb(fx.db);
});

/** The branch's totals and any broken per-row rule. */
async function check(studentIds: string[], today: string) {
  const one = async (q: SQL) =>
    Number(((await fx.db.execute(q)) as unknown as { rows: { v: string | number }[] }).rows[0].v);
  const c = fx.miamiId;
  const paid = await one(
    sql`SELECT COALESCE(SUM(amount), 0) AS v FROM payments WHERE center_id = ${c} AND voided_at IS NULL`,
  );
  const allocated = await one(sql`SELECT COALESCE(SUM(pa.amount), 0) AS v FROM payment_allocations pa
    JOIN payments p ON p.id = pa.payment_id AND p.center_id = pa.center_id AND p.voided_at IS NULL
    WHERE pa.center_id = ${c}`);
  const refunded = await one(sql`SELECT COALESCE(SUM(amount), 0) AS v FROM refunds WHERE center_id = ${c}`);
  const overAllocated = await one(sql`SELECT count(*) AS v FROM charges ch
    WHERE ch.center_id = ${c} AND ch.amount < (SELECT COALESCE(SUM(pa.amount), 0) FROM payment_allocations pa
      JOIN payments p ON p.id = pa.payment_id AND p.center_id = pa.center_id AND p.voided_at IS NULL
      WHERE pa.charge_id = ch.id)`);
  const overSpent = await one(sql`SELECT count(*) AS v FROM payments p
    WHERE p.center_id = ${c} AND p.amount < (SELECT COALESCE(SUM(pa.amount), 0) FROM payment_allocations pa
      WHERE pa.payment_id = p.id)`);
  let credits = 0;
  const negative: string[] = [];
  for (const id of studentIds) {
    const l = await readLedger(fx.db, c, id, today);
    credits += l.credit;
    if (l.credit < 0) negative.push(id);
  }
  return { paid, allocated, refunded, credits, negative, overAllocated, overSpent };
}

describe("reconciliation over a seeded random sequence", () => {
  it("80 steps of collect, ticked collect, void, refund, waive, adjust, new month and a mistaken enrolment keep the books balanced", async () => {
    const rand = prng(20261214);
    const pick = <T>(xs: T[]): T => xs[Math.floor(rand() * xs.length)];
    const int = (lo: number, hi: number) => lo + Math.floor(rand() * (hi - lo + 1));

    // Three students, each in one or two groups since Sep 2026.
    const kids: string[] = [];
    for (let i = 0; i < 3; i++) {
      const s = await makeStudent(fx, "miami");
      for (let g = 0; g < 1 + (i % 2); g++) {
        const group = await makeGroup(fx, "miami", { monthlyFee: int(3, 8) * 1000 });
        await fx.db
          .insert(enrollments)
          .values({ centerId: fx.miamiId, studentId: s.id, groupId: group.id, startDate: "2026-09-01" });
      }
      kids.push(s.id);
    }

    let period = "2026-10";
    const today = () => periodDueDate(period).replace(/-01$/, "-15");
    const now = () => new Date(`${today()}T08:00:00Z`);
    await fx.db.transaction((tx) => ensureMonthlyCharges(tx, { period, centerId: fx.miamiId }));

    const done: Record<string, number> = {};
    const refused: Record<string, number> = {};
    const expected = new Set(["refunded", "alreadyVoided", "alreadyWaived", "nothingLeft", "belowPaid", "overCredit", "chargeNotOpen"]);
    const steps = ["collect", "ticked", "void", "refund", "waive", "adjust", "month", "mistake"] as const;

    for (let step = 0; step < 80; step++) {
      const kind = pick([...steps]);
      const studentId = pick(kids);
      const ledger = await readLedger(fx.db, fx.miamiId, studentId, today());
      const notWaived = ledger.charges.filter((c) => c.status !== "waived");
      try {
        switch (kind) {
          case "collect":
            await collectPayment(fx.db, owner, miami, { studentId, amount: int(1, 150) * 100 }, now());
            break;
          case "ticked": {
            const open = ledger.charges.filter((c) => c.remaining > 0);
            const chargeIds = open.filter(() => rand() < 0.5).map((c) => c.id);
            await collectPayment(fx.db, owner, miami, { studentId, amount: int(1, 150) * 100, chargeIds }, now());
            break;
          }
          case "void": {
            const live = await fx.db
              .select({ id: payments.id })
              .from(payments)
              .where(and(eq(payments.studentId, studentId), rand() < 0.8 ? isNull(payments.voidedAt) : sql`true`));
            if (live.length === 0) continue;
            await voidPayment(fx.db, owner, miami, pick(live).id, "غلط في الإيصال", now());
            break;
          }
          case "refund": {
            // Mostly within the credit, sometimes over it.
            const amount = rand() < 0.8 && ledger.credit > 0 ? int(1, ledger.credit) : ledger.credit + int(1, 1000);
            await refundCredit(fx.db, owner, miami, studentId, amount, "رجوع", now());
            break;
          }
          case "waive":
            if (ledger.charges.length === 0) continue;
            await waiveCharge(fx.db, owner, miami, pick(ledger.charges).id, "سماح", now());
            break;
          case "adjust": {
            if (notWaived.length === 0) continue;
            const c = pick(notWaived);
            // Sometimes below what is paid, to hit `belowPaid`.
            const amount = Math.max(1, c.paid + int(-1000, 6000));
            await adjustCharge(fx.db, owner, miami, c.id, amount, "تعديل");
            break;
          }
          case "mistake": {
            // Enrolled (credit pays the fee at once), sometimes paid at the desk, removed the same day.
            const group = await makeGroup(fx, "miami", { monthlyFee: int(3, 8) * 1000 });
            const { id } = await enrollStudent(fx.db, owner, miami, studentId, { groupId: group.id }, now());
            if (rand() < 0.3) await collectPayment(fx.db, owner, miami, { studentId, amount: int(1, 90) * 100 }, now());
            await endEnrollment(fx.db, owner, miami, id, {}, now());
            break;
          }
          case "month":
            period = addPeriods(period, 1);
            await fx.db.transaction((tx) => ensureMonthlyCharges(tx, { period, centerId: fx.miamiId }));
            break;
        }
        done[kind] = (done[kind] ?? 0) + 1;
      } catch (err) {
        if (!(err instanceof ValidationError) || !expected.has(err.payload.code)) throw err;
        refused[err.payload.code] = (refused[err.payload.code] ?? 0) + 1;
      }

      const t = await check(kids, today());
      const at = `step ${step} (${kind})`;
      expect(t.paid, at).toBe(t.allocated + t.credits + t.refunded);
      expect(t.negative, at).toEqual([]);
      expect(t.overAllocated, at).toBe(0);
      expect(t.overSpent, at).toBe(0);
    }

    // The sequence exercised every kind of write, and some refusals.
    for (const kind of steps) expect(done[kind] ?? 0, kind).toBeGreaterThan(0);
    expect(Object.keys(refused).length).toBeGreaterThan(0);
  });
});
