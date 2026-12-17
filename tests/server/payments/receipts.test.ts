import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { centers, charges, enrollments, paymentRequirements, receiptCounters } from "@/db/schema";
import { ForbiddenError, NotFoundError, ValidationError } from "@/lib/errors";
import type { Actor } from "@/server/actor";
import { collectPayment } from "@/server/payments/collect";
import { voidPayment } from "@/server/payments/fixes";
import { applyCredit, readLedger } from "@/server/payments/ledger";
import { getReceipt, listReceipts } from "@/server/payments/receipts";
import type { CenterScope } from "@/server/scope";
import { purgeTermCleanups, startTermCleanup } from "@/server/students/term-cleanup";
import { createFixture, makeActor, makeGroup, makeStudent, type Fixture } from "../../helpers/fixtures";
import { testScope } from "../../helpers/scope";
import { closeTestDb } from "../../helpers/test-db";

// The receipt slip's data and the «المدفوعات» page's list (spec 2026-12-14-payments-design
// §5.6, §5.9): what the slip prints, branch isolation, the date range in Cairo time, the
// search and the total.

let fx: Fixture;
let owner: Actor;
let viewer: Actor;
let collector: Actor;
let outsider: Actor;
let miami: CenterScope;
let seouf: CenterScope;
let all: CenterScope;

/** 2026-12-14 10:00 in Cairo. */
const NOW = new Date("2026-12-14T08:00:00Z");

beforeAll(async () => {
  fx = await createFixture();
  owner = await makeActor(fx, { role: "owner", username: "owner1" });
  viewer = await makeActor(fx, { role: "staff", center: "miami", username: "mview", permissions: ["payments.view"] });
  collector = await makeActor(fx, { role: "staff", center: "miami", username: "madd", permissions: ["payments.add"] });
  outsider = await makeActor(fx, { role: "staff", center: "miami", username: "mnone", permissions: ["students.view"] });
  miami = await testScope(fx, fx.miamiId);
  seouf = await testScope(fx, fx.seoufId);
  all = await testScope(fx, "all");
});
afterAll(async () => {
  await closeTestDb(fx.db);
});

type Branch = "miami" | "seouf";
type Kid = { id: string; code: string; centerId: string; enrollmentId: string };

const centerOf = (b: Branch) => (b === "miami" ? fx.miamiId : fx.seoufId);

async function kid(branch: Branch = "miami", name?: string): Promise<Kid> {
  const group = await makeGroup(fx, branch, { monthlyFee: 6000 });
  const s = await makeStudent(fx, branch, { name });
  const centerId = centerOf(branch);
  const [e] = await fx.db
    .insert(enrollments)
    .values({ centerId, studentId: s.id, groupId: group.id, startDate: "2026-09-01" })
    .returning();
  return { id: s.id, code: s.code, centerId, enrollmentId: e.id };
}

async function charge(k: Kid, period: string, amount = 6000) {
  const [row] = await fx.db
    .insert(charges)
    .values({ centerId: k.centerId, studentId: k.id, kind: "monthly", enrollmentId: k.enrollmentId, period, amount, dueDate: `${period}-01` })
    .returning();
  return row;
}

async function failure(p: Promise<unknown>): Promise<unknown> {
  try {
    await p;
  } catch (err) {
    return err;
  }
  throw new Error("expected a failure");
}

const scopeOf = (b: Branch) => (b === "miami" ? miami : seouf);
const pay = (k: Kid, amount: number, at: Date = NOW, branch: Branch = "miami", note?: string) =>
  collectPayment(fx.db, owner, scopeOf(branch), { studentId: k.id, amount, note }, at);

describe("getReceipt", () => {
  it("prints the payment's on_receipt lines with labels; credit spent later is not on the slip; snapshots as stored", async () => {
    const k = await kid("miami", "سلمى أحمد");
    await charge(k, "2026-12");
    const r = await pay(k, 10_000, NOW, "miami", "  دفع أبوها  ");

    // Later: January's fee is created and paid from this payment's credit (on_receipt false).
    await charge(k, "2027-01");
    await fx.db.transaction((tx) => applyCredit(tx, k.centerId, k.id));
    expect((await readLedger(fx.db, k.centerId, k.id, "2026-12-14")).credit).toBe(0);

    const v = await getReceipt(fx.db, viewer, miami, r.paymentId);
    const [center] = await fx.db.select().from(centers).where(eq(centers.id, fx.miamiId));
    expect(v).toMatchObject({
      paymentId: r.paymentId,
      receiptNo: r.receiptNo,
      branchName: center.name,
      receivedAt: NOW.toISOString(),
      student: { name: "سلمى أحمد", code: k.code },
      amount: 10_000,
      toCredit: 4000,
      owesAfter: 0,
      creditAfter: 4000,
      receivedBy: "owner1",
      note: "دفع أبوها",
      voided: null,
    });
    expect(v.lines).toHaveLength(1);
    expect(v.lines[0].amount).toBe(6000);
    expect(v.lines[0].label.period).toBe("2026-12");
    expect(v.lines[0].label.title).toBeNull();
    expect(v.lines[0].label.groupName).toEqual(expect.stringContaining(" – "));
    expect(Array.isArray(v.branchPhones)).toBe(true);
  });

  it("lists every fee paid, oldest first, and a one-off charge by its title", async () => {
    const k = await kid();
    await charge(k, "2026-11");
    await charge(k, "2026-12");
    const [req] = await fx.db
      .insert(paymentRequirements)
      .values({ centerId: k.centerId, title: "كتاب الترم", amount: 2500, target: "students", dueDate: "2026-12-10" })
      .returning();
    await fx.db.insert(charges).values({
      centerId: k.centerId,
      studentId: k.id,
      kind: "requirement",
      requirementId: req.id,
      amount: 2500,
      dueDate: "2026-12-10",
    });
    const r = await pay(k, 14_500);
    const v = await getReceipt(fx.db, owner, miami, r.paymentId);
    expect(v.lines.map((l) => [l.label.period, l.label.title, l.amount])).toEqual([
      ["2026-11", null, 6000],
      ["2026-12", null, 6000],
      [null, "كتاب الترم", 2500],
    ]);
    expect(v.toCredit).toBe(0);
    expect(v.note).toBeNull();
  });

  it("a cancelled receipt carries when, who and why", async () => {
    const k = await kid();
    await charge(k, "2026-12");
    const r = await pay(k, 6000);
    const at = new Date("2026-12-14T09:00:00Z");
    await voidPayment(fx.db, owner, miami, r.paymentId, "اتكتب غلط", at);
    const v = await getReceipt(fx.db, viewer, miami, r.paymentId);
    expect(v.voided).toEqual({ at: at.toISOString(), by: "owner1", reason: "اتكتب غلط" });
    // The slip keeps what it printed: its lines and snapshots are unchanged.
    expect(v.lines).toHaveLength(1);
    expect(v.owesAfter).toBe(0);
  });

  it("another branch's receipt or a malformed id is not found; all branches may read", async () => {
    const k = await kid();
    await charge(k, "2026-12");
    const r = await pay(k, 6000);
    expect(await failure(getReceipt(fx.db, owner, seouf, r.paymentId))).toBeInstanceOf(NotFoundError);
    expect(await failure(getReceipt(fx.db, owner, miami, "nope"))).toBeInstanceOf(NotFoundError);
    expect(await failure(getReceipt(fx.db, owner, miami, "00000000-0000-4000-8000-000000000000"))).toBeInstanceOf(
      NotFoundError,
    );
    expect((await getReceipt(fx.db, owner, all, r.paymentId)).paymentId).toBe(r.paymentId);
  });

  it("a new-term clean-up leaves the receipts in the list, the total and the reprint until the purge", async () => {
    const f = await createFixture();
    try {
      const boss = await makeActor(f, { role: "owner", username: "owner1" });
      const scope = await testScope(f, f.miamiId);
      const s = await makeStudent(f, "miami", { name: "سلمى أحمد" });
      const take = (amount: number) => collectPayment(f.db, boss, scope, { studentId: s.id, amount }, NOW);
      const r = await take(50_000);
      await take(30_000);
      const day = { from: "2026-12-14", to: "2026-12-14" };
      const read = async () => ({
        list: await listReceipts(f.db, boss, scope, day),
        byName: await listReceipts(f.db, boss, scope, { ...day, search: "سلمى" }),
        byCode: await listReceipts(f.db, boss, scope, { ...day, search: s.code }),
        slip: await getReceipt(f.db, boss, scope, r.paymentId),
      });
      const before = await read();
      expect([before.list.total, before.byName.total, before.byCode.total]).toEqual([80_000, 80_000, 80_000]);

      const [branch] = await f.db.select({ name: centers.name }).from(centers).where(eq(centers.id, f.miamiId));
      await startTermCleanup(f.db, boss, scope, { confirmName: branch.name });
      expect(await read()).toEqual(before);
      // Nothing on them can be changed (ruling 17).
      expect(await failure(voidPayment(f.db, boss, scope, r.paymentId, "غلط", NOW))).toBeInstanceOf(NotFoundError);

      expect(await purgeTermCleanups(f.db, new Date(Date.now() + 8 * 864e5))).toEqual({ purged: 1, failed: 0 });
      expect(await failure(getReceipt(f.db, boss, scope, r.paymentId))).toBeInstanceOf(NotFoundError);
      expect(await listReceipts(f.db, boss, scope, day)).toEqual({ rows: [], total: 0 });
    } finally {
      await closeTestDb(f.db);
    }
  });

  it("needs payments.view", async () => {
    const k = await kid();
    await charge(k, "2026-12");
    const r = await pay(k, 6000);
    expect(await failure(getReceipt(fx.db, collector, miami, r.paymentId))).toBeInstanceOf(ForbiddenError);
    expect(await failure(getReceipt(fx.db, outsider, miami, r.paymentId))).toBeInstanceOf(ForbiddenError);
  });
});

describe("listReceipts", () => {
  // Seouf in October 2026 (Cairo summer time, UTC+3), so nothing else in this file is in range.
  let salma: Kid;
  let omar: Kid;
  let other: Kid;
  const ids: Record<string, string> = {};

  beforeAll(async () => {
    salma = await kid("seouf", "سلمى حسن");
    omar = await kid("seouf", "عمر خالد");
    other = await kid("miami", "سلمى يوسف");
    // Seouf's next receipt is 123.
    await fx.db
      .insert(receiptCounters)
      .values({ centerId: fx.seoufId, lastNo: 122 })
      .onConflictDoUpdate({ target: receiptCounters.centerId, set: { lastNo: 122 } });
    // 2026-10-11 00:30 Cairo: the first minutes of the 11th.
    ids.early = (await pay(salma, 1000, new Date("2026-10-10T21:30:00Z"), "seouf")).paymentId;
    // 2026-10-10 23:30 Cairo: the day before.
    ids.before = (await pay(omar, 2000, new Date("2026-10-10T20:30:00Z"), "seouf")).paymentId;
    // 2026-10-12 23:59 Cairo: the last minute of the 12th.
    ids.late = (await pay(omar, 4000, new Date("2026-10-12T20:59:00Z"), "seouf")).paymentId;
    // 2026-10-13 00:10 Cairo: the day after.
    ids.after = (await pay(salma, 8000, new Date("2026-10-12T21:10:00Z"), "seouf")).paymentId;
    // 2026-10-12 noon Cairo, then cancelled.
    ids.voided = (await pay(salma, 16_000, new Date("2026-10-12T09:00:00Z"), "seouf")).paymentId;
    await voidPayment(fx.db, owner, seouf, ids.voided, "غلط");
    // Miami, same days.
    ids.miami = (await pay(other, 32_000, new Date("2026-10-11T09:00:00Z"), "miami")).paymentId;
  });

  it("takes Cairo dates inclusively, newest first; total ignores cancelled receipts", async () => {
    const { rows, total } = await listReceipts(fx.db, owner, seouf, { from: "2026-10-11", to: "2026-10-12" });
    expect(rows.map((r) => r.paymentId)).toEqual([ids.late, ids.voided, ids.early]);
    expect(total).toBe(5000);
    const voided = rows.find((r) => r.paymentId === ids.voided)!;
    expect(voided.voided).toBe(true);
    expect(rows.find((r) => r.paymentId === ids.late)).toMatchObject({
      receiptNo: 125,
      receivedAt: "2026-10-12T20:59:00.000Z",
      studentName: "عمر خالد",
      studentCode: omar.code,
      amount: 4000,
      receivedBy: "owner1",
      voided: false,
    });
    const one = await listReceipts(fx.db, owner, seouf, { from: "2026-10-10", to: "2026-10-10" });
    expect(one.rows.map((r) => r.paymentId)).toEqual([ids.before]);
  });

  it("searches a receipt number exactly, or the student's name or code", async () => {
    const range = { from: "2026-10-01", to: "2026-10-31" };
    const byNo = await listReceipts(fx.db, owner, seouf, { ...range, search: "123" });
    expect(byNo.rows.map((r) => r.receiptNo)).toEqual([123]);
    expect(byNo.total).toBe(1000);
    // Arabic digits read as the same number.
    expect((await listReceipts(fx.db, owner, seouf, { ...range, search: "١٢٣" })).rows.map((r) => r.receiptNo)).toEqual([123]);
    expect((await listReceipts(fx.db, owner, seouf, { ...range, search: "12" })).rows).toEqual([]);

    const byName = await listReceipts(fx.db, owner, seouf, { ...range, search: "سلمي" });
    expect(byName.rows.map((r) => r.paymentId)).toEqual([ids.after, ids.voided, ids.early]);
    expect(byName.total).toBe(9000);

    const byCode = await listReceipts(fx.db, owner, seouf, { ...range, search: omar.code.toLowerCase() });
    expect(byCode.rows.map((r) => r.paymentId)).toEqual([ids.late, ids.before]);
  });

  it("keeps to the branch; all branches show every branch with its name", async () => {
    const range = { from: "2026-10-11", to: "2026-10-11" };
    expect((await listReceipts(fx.db, owner, miami, range)).rows.map((r) => r.paymentId)).toEqual([ids.miami]);
    const everyone = await listReceipts(fx.db, owner, all, range);
    expect(everyone.rows.map((r) => r.paymentId)).toEqual([ids.miami, ids.early]);
    expect(everyone.total).toBe(33_000);
    const [seoufCenter] = await fx.db.select({ name: centers.name }).from(centers).where(eq(centers.id, fx.seoufId));
    expect(everyone.rows[1].branchName).toBe(seoufCenter.name);
  });

  it("needs payments.view; refuses a malformed date", async () => {
    const range = { from: "2026-10-11", to: "2026-10-12" };
    expect(await failure(listReceipts(fx.db, collector, miami, range))).toBeInstanceOf(ForbiddenError);
    expect(await failure(listReceipts(fx.db, owner, miami, { from: "2026-13-01", to: "2026-10-12" }))).toBeInstanceOf(
      ValidationError,
    );
    expect(await failure(listReceipts(fx.db, owner, miami, { from: "x", to: "2026-10-12" }))).toBeInstanceOf(
      ValidationError,
    );
  });

  it("shows at most 500 rows; the total still counts them all", async () => {
    const k = await kid("seouf");
    const at = new Date("2026-08-01T09:00:00Z");
    // 501 receipts straight into the table, outside the service (speed).
    await fx.db.execute(sql`
      INSERT INTO payments (center_id, student_id, receipt_no, amount, received_at, owes_after, credit_after)
      SELECT ${k.centerId}::uuid, ${k.id}::uuid, 100000 + g, 100, ${at.toISOString()}::timestamptz, 0, 0
      FROM generate_series(1, 501) AS g
    `);
    const { rows, total } = await listReceipts(fx.db, owner, seouf, { from: "2026-08-01", to: "2026-08-01" });
    expect(rows).toHaveLength(500);
    expect(rows[0].receiptNo).toBe(100_501);
    expect(total).toBe(50_100);
  });
});
