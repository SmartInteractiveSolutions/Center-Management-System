import ExcelJS from "exceljs";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  attendance, centers, charges, classSessions, enrollments, groups, paymentAllocations, paymentRequirements, payments, refunds, students,
} from "@/db/schema";
import ar from "@/i18n/dictionaries/ar.json";
import en from "@/i18n/dictionaries/en.json";
import type { Dictionary } from "@/i18n/get-dictionary";
import { ForbiddenError, ValidationError } from "@/lib/errors";
import type { Actor } from "@/server/actor";
import {
  absenceReport, attendanceRate, debtsReport, incomeReport, overviewReport, paymentsReport, reportOptions,
} from "@/server/reports/reads";
import { loadReport, parseReportQuery, REPORT_VIEWS, reportParams, reportViews } from "@/server/reports/report";
import { reportWorkbook } from "@/server/reports/workbook";
import type { CenterScope } from "@/server/scope";
import { createFixture, makeActor, makeGroup, makeStudent, type Fixture, type MadeStudent } from "../../helpers/fixtures";
import { testScope } from "../../helpers/scope";
import { closeTestDb } from "../../helpers/test-db";

// December 2026 in Miami: two groups, three students, one one-off fee.
//   A  g1 200 paid 200; g2 150 paid 50 (100 left)      B  g1 200 paid 0
//   C  g1 200 forgiven; one-off 80 paid 30 (50 left); C is stopped
// Receipts: #1 12-05 A 300 (200 g1 + 50 g2 + 50 credit), #2 12-10 C 30 (one-off), #3 12-10 B 70 cancelled.
// A got the 50 credit back on 12-11. Seouf: one student took a 500 receipt, all of it to a paid fee.

let fx: Fixture;
let manager: Actor;
let owner: Actor;
let miami: CenterScope;
let seouf: CenterScope;
let all: CenterScope;
let g1: string;
let g2: string;
let a: MadeStudent;
let b: MadeStudent;
let c: MadeStudent;

const DEC = { from: "2026-12-01", to: "2026-12-31" };
const NOW = new Date("2026-12-20T10:00:00Z");

async function enroll(center: string, groupId: string, studentId: string) {
  const [e] = await fx.db
    .insert(enrollments)
    .values({ centerId: center, groupId, studentId, startDate: "2026-12-01" })
    .returning({ id: enrollments.id });
  return e.id;
}
async function fee(center: string, studentId: string, enrollmentId: string, amount: number, over = {}) {
  const [row] = await fx.db
    .insert(charges)
    .values({ centerId: center, studentId, kind: "monthly", enrollmentId, period: "2026-12", amount, dueDate: "2026-12-01", ...over })
    .returning({ id: charges.id });
  return row.id;
}
async function pay(center: string, studentId: string, receiptNo: number, amount: number, at: string, to: [string, number, boolean?][], over = {}) {
  const [p] = await fx.db
    .insert(payments)
    .values({ centerId: center, studentId, receiptNo, amount, receivedAt: new Date(at), receivedBy: manager.userId, owesAfter: 0, creditAfter: 0, ...over })
    .returning({ id: payments.id });
  for (const [chargeId, n, onReceipt = true] of to) {
    await fx.db.insert(paymentAllocations).values({ centerId: center, paymentId: p.id, chargeId, amount: n, onReceipt });
  }
}

beforeAll(async () => {
  fx = await createFixture();
  manager = await makeActor(fx, { role: "manager", center: "miami", username: "mgr" });
  owner = await makeActor(fx, { role: "owner", username: "owner1" });
  miami = await testScope(fx, fx.miamiId);
  seouf = await testScope(fx, fx.seoufId);
  all = await testScope(fx, "all");
  g1 = (await makeGroup(fx, "miami")).id;
  g2 = (await makeGroup(fx, "miami")).id;
  a = await makeStudent(fx, "miami", { name: "أحمد" });
  b = await makeStudent(fx, "miami", { name: "بسمة" });
  c = await makeStudent(fx, "miami", { name: "جميلة" });
  const m = fx.miamiId;
  const a1 = await fee(m, a.id, await enroll(m, g1, a.id), 20_000);
  const a2 = await fee(m, a.id, await enroll(m, g2, a.id), 15_000);
  const b1 = await fee(m, b.id, await enroll(m, g1, b.id), 20_000);
  await fee(m, c.id, await enroll(m, g1, c.id), 20_000, { waivedAt: NOW, waiveReason: "ظروف" });
  const [req] = await fx.db
    .insert(paymentRequirements)
    .values({ centerId: m, title: "مذكرة", amount: 8_000, target: "group", groupId: g1, dueDate: "2026-12-10" })
    .returning();
  const [c1] = await fx.db
    .insert(charges)
    .values({ centerId: m, studentId: c.id, kind: "requirement", requirementId: req.id, amount: 8_000, dueDate: "2026-12-10" })
    .returning();
  await fx.db.update(students).set({ status: "inactive" }).where(eq(students.id, c.id));
  // One of A's fees is paid in two rows: part on the receipt, part from credit later.
  await pay(m, a.id, 1, 30_000, "2026-12-05T10:00:00Z", [[a1, 20_000], [a2, 3_000], [a2, 2_000, false]]);
  await pay(m, c.id, 2, 3_000, "2026-12-10T10:00:00Z", [[c1.id, 3_000]]);
  await pay(m, b.id, 3, 7_000, "2026-12-10T11:00:00Z", [[b1, 7_000]], { voidedAt: NOW, voidReason: "غلط" });
  await fx.db.insert(refunds).values({ centerId: m, studentId: a.id, amount: 5_000, reason: "ساب", refundedAt: new Date("2026-12-11T10:00:00Z") });

  const s = fx.seoufId;
  const sg = (await makeGroup(fx, "seouf")).id;
  const x = await makeStudent(fx, "seouf", { name: "سيف" });
  // 23:30 on the 5th in Cairo.
  await pay(s, x.id, 1, 50_000, "2026-12-05T21:30:00Z", [[await fee(s, x.id, await enroll(s, sg, x.id), 50_000), 50_000]]);

  const mark = async (groupId: string, date: string, closed: boolean, rows: [string, "present" | "late" | "absent" | "excused", boolean?][]) => {
    const [cs] = await fx.db
      .insert(classSessions)
      .values({ centerId: m, groupId, date, closedAt: closed ? NOW : null })
      .returning();
    for (const [studentId, status, guest = false] of rows) {
      await fx.db.insert(attendance).values({ centerId: m, sessionId: cs.id, studentId, status, method: "manual", guest });
    }
  };
  await mark(g1, "2026-12-05", true, [[a.id, "present"], [b.id, "absent"]]);
  await mark(g1, "2026-12-12", true, [[a.id, "late"], [b.id, "absent"]]);
  await mark(g1, "2026-12-19", true, [[a.id, "absent"], [b.id, "excused"]]);
  await mark(g1, "2026-12-26", false, [[a.id, "absent"]]);
  await mark(g2, "2026-12-05", true, [[b.id, "absent", true]]);
});
afterAll(async () => {
  await closeTestDb(fx.db);
});

describe("payments", () => {
  it("lists what was really taken, with what it paid, and never a cancelled receipt", async () => {
    const rows = await paymentsReport(fx.db, manager, miami, DEC);
    expect(rows.map((r) => [r.receiptNo, r.amount, r.credit, r.paidFor.length])).toEqual([[2, 3_000, 0, 1], [1, 30_000, 5_000, 2]]);
    expect(rows[0].paidFor[0].title).toBe("مذكرة");
  });
  it("counts only the matching part under a filter", async () => {
    const amounts = async (f: object) => (await paymentsReport(fx.db, manager, miami, { ...DEC, ...f })).map((r) => [r.receiptNo, r.amount]);
    expect(await amounts({ groupId: g1 })).toEqual([[1, 20_000]]);
    expect(await amounts({ groupId: g2 })).toEqual([[1, 5_000]]);
    expect(await amounts({ search: "جميله" })).toEqual([[2, 3_000]]);
    expect(await amounts({ search: a.code })).toEqual([[1, 30_000]]);
    expect(await amounts({ search: "zzz" })).toEqual([]);
  });
  it("goes by the Cairo day", async () => {
    const on = async (d: string) => (await paymentsReport(fx.db, owner, seouf, { from: d, to: d })).length;
    expect([await on("2026-12-05"), await on("2026-12-06")]).toEqual([1, 0]);
  });
});

describe("debts", () => {
  const flat = async (q: object = {}) =>
    (await debtsReport(fx.db, manager, miami, { from: null, to: "2026-12-31", ...q })).map((s) => [
      s.title ?? "group",
      s.rows.map((r) => [r.name, r.required, r.paid, r.remaining, r.state]),
    ]);
  it("lists who owes, group by group, then the one-off fees; a forgiven fee and a paid one never", async () => {
    expect(await flat()).toEqual([
      ["group", [["بسمة", 20_000, 0, 20_000, "active"]]],
      ["group", [["أحمد", 15_000, 5_000, 10_000, "active"]]],
      ["مذكرة", [["جميلة", 8_000, 3_000, 5_000, "inactive"]]],
    ]);
  });
  it("leaves out stopped students, other days and other groups when asked", async () => {
    expect(await flat({ activeOnly: true })).toHaveLength(2);
    expect(await flat({ from: "2026-12-05" })).toHaveLength(1);
    expect(await flat({ to: "2026-11-30" })).toEqual([]);
    expect(await flat({ groupId: g2 })).toHaveLength(1);
  });
  it("shows phones only with students.view", async () => {
    const money = await makeActor(fx, { role: "staff", center: "miami", username: "money", permissions: ["financialReports.view"] });
    const phone = async (x: Actor) => (await debtsReport(fx.db, x, miami, { from: null, to: "2026-12-31" }))[0].rows[0].parentPhone;
    expect(await phone(money)).toBeNull();
    expect(await phone(manager)).toMatch(/^\d+$/);
  });
});

describe("income", () => {
  it("adds up: collected on fees + unspent = received, and agrees with the payments report", async () => {
    const r = await incomeReport(fx.db, manager, miami, DEC);
    expect(r).toMatchObject({ received: 33_000, unspent: 5_000, refunded: 5_000, outstanding: 35_000 });
    expect(r.groups.map((g) => [g.groupId, g.collected, g.outstanding])).toEqual([
      [g1, 20_000, 20_000],
      [g2, 5_000, 10_000],
      [null, 3_000, 5_000],
    ]);
    expect(r.byDate).toEqual([
      { key: "2026-12-05", received: 30_000, refunded: 0 },
      { key: "2026-12-10", received: 3_000, refunded: 0 },
      { key: "2026-12-11", received: 0, refunded: 5_000 },
    ]);
    const paid = await paymentsReport(fx.db, manager, miami, DEC);
    expect(paid.reduce((n, p) => n + p.amount, 0)).toBe(r.received);
  });
  it("shows only the group's own money under a filter", async () => {
    expect(await incomeReport(fx.db, manager, miami, { ...DEC, groupId: g2 })).toMatchObject({
      received: 5_000, unspent: 0, refunded: null, outstanding: 10_000,
    });
  });
  it("goes by month over a long range, and by branch in All branches", async () => {
    const r = await incomeReport(fx.db, owner, all, { from: "2026-01-01", to: "2026-12-31" });
    expect(r.byDate).toEqual([{ key: "2026-12", received: 83_000, refunded: 5_000 }]);
    expect(r.groups).toHaveLength(4);
  });
});

describe("absence", () => {
  const list = async (q: object = {}) =>
    (await absenceReport(fx.db, manager, miami, { ...DEC, min: 1, ...q })).map((r) => [r.name, r.absent, r.present, r.late, r.excused]);
  it("counts closed classes, without guests, most absences first", async () => {
    expect(await list()).toEqual([["بسمة", 2, 0, 0, 1], ["أحمد", 1, 1, 1, 0]]);
    expect(await list({ min: 2 })).toHaveLength(1);
    expect(await list({ groupId: g2 })).toEqual([]);
    expect(await list({ to: "2026-12-05" })).toEqual([["بسمة", 1, 0, 0, 0]]);
    expect(await list({ to: "2026-12-05", min: 0 })).toHaveLength(2);
  });
  it("rates attendance without excused classes", () => {
    expect(attendanceRate({ present: 1, late: 1, absent: 2 })).toBe(0.5);
    expect(attendanceRate({ present: 0, late: 0, absent: 0 })).toBeNull();
  });
});

describe("overview", () => {
  it("puts every branch side by side, whichever is chosen", async () => {
    const rows = await overviewReport(fx.db, owner, DEC, "2026-12-20");
    const miamiRow = rows.find((r) => r.received === 33_000);
    expect(rows).toHaveLength(2);
    // A 100 + B 200 + C 50.
    expect(miamiRow).toMatchObject({ students: 2, groups: 2, owed: 35_000, present: 1, late: 1, absent: 3 });
    expect(rows.find((r) => r !== miamiRow)).toMatchObject({ students: 1, groups: 1, received: 50_000, owed: 0 });
  });
  it("is for the roles that work in every branch", async () => {
    await expect(overviewReport(fx.db, manager, DEC, "2026-12-20")).rejects.toBeInstanceOf(ForbiddenError);
    expect(reportViews(manager)).toEqual(["payments", "debts", "income", "absence"]);
    expect(reportViews(owner)).toEqual([...REPORT_VIEWS]);
  });
});

describe("rights and branches", () => {
  it("keeps money and absence reports to their own permission", async () => {
    const money = await makeActor(fx, { role: "staff", center: "miami", username: "fin", permissions: ["financialReports.view"] });
    const doors = await makeActor(fx, { role: "staff", center: "miami", username: "att", permissions: ["attendanceReports.view"] });
    const none = await makeActor(fx, { role: "staff", center: "miami", username: "none", permissions: ["payments.view"] });
    for (const x of [doors, none]) {
      await expect(paymentsReport(fx.db, x, miami, DEC)).rejects.toBeInstanceOf(ForbiddenError);
      await expect(debtsReport(fx.db, x, miami, DEC)).rejects.toBeInstanceOf(ForbiddenError);
      await expect(incomeReport(fx.db, x, miami, DEC)).rejects.toBeInstanceOf(ForbiddenError);
    }
    for (const x of [money, none]) await expect(absenceReport(fx.db, x, miami, { ...DEC, min: 1 })).rejects.toBeInstanceOf(ForbiddenError);
    await expect(reportOptions(fx.db, none, miami)).rejects.toBeInstanceOf(ForbiddenError);
    expect([reportViews(money), reportViews(doors), reportViews(none)]).toEqual([["payments", "debts", "income"], ["absence"], []]);
  });
  it("shows a branch only its own", async () => {
    expect(await paymentsReport(fx.db, owner, seouf, DEC)).toHaveLength(1);
    expect(await debtsReport(fx.db, owner, seouf, DEC)).toEqual([]);
    expect(await absenceReport(fx.db, owner, seouf, { ...DEC, min: 0 })).toEqual([]);
    expect((await reportOptions(fx.db, owner, seouf)).groups).toHaveLength(1);
    // Another branch's group id finds nothing.
    expect(await paymentsReport(fx.db, owner, seouf, { ...DEC, groupId: g1 })).toEqual([]);
  });
  it("refuses a date that isn't one", async () => {
    await expect(incomeReport(fx.db, manager, miami, { from: "x", to: "2026-12-31" })).rejects.toBeInstanceOf(ValidationError);
  });
});

describe("the page's address", () => {
  it("falls back to each report's own days and ignores what it doesn't know", async () => {
    const options = await reportOptions(fx.db, manager, miami);
    const parse = (sp: Record<string, string>, x = manager) => parseReportQuery(sp, x, options, NOW);
    expect(parse({})).toMatchObject({ view: "payments", from: "2026-12-20", to: "2026-12-20" });
    expect(parse({ view: "debts" })).toMatchObject({ from: null, to: "2026-12-20" });
    expect(parse({ view: "income", from: "bad" })).toMatchObject({ from: "2026-12-01", to: "2026-12-20" });
    expect(parse({ view: "income", from: "2026-12-10", to: "2026-12-05" })).toMatchObject({ from: "2026-12-05", to: "2026-12-10" });
    expect(parse({ view: "overview", group: "nope" })).toMatchObject({ view: "payments", group: "" });
    expect(parse({ view: "absence", min: "-3", group: g1 })).toMatchObject({ min: 0, group: g1 });
    const q = parse({ view: "absence", group: g1, min: "2" })!;
    expect(parseReportQuery(reportParams(q), manager, options, NOW)).toEqual(q);
  });
});

describe("page and Excel", () => {
  const dicts = { ar, en } as unknown as Record<"ar" | "en", Dictionary>;
  for (const locale of ["ar", "en"] as const) {
    it.each(REPORT_VIEWS)(`${locale}: lays out %s with a cell for every column`, async (view) => {
      const options = await reportOptions(fx.db, owner, all);
      const q = parseReportQuery({ view, from: view === "debts" ? "" : DEC.from, to: DEC.to }, owner, options, NOW)!;
      const report = await loadReport(fx.db, owner, all, q, options, dicts[locale], locale, NOW);
      expect(report.sections.length).toBeGreaterThan(0);
      for (const s of report.sections) {
        expect(s.rows.length).toBeGreaterThan(0);
        for (const r of s.rows) expect(r.cells).toHaveLength(s.columns.length);
        if (s.total) expect(s.total).toHaveLength(s.columns.length);
      }
      const wb = new ExcelJS.Workbook();
      await wb.xlsx.load((await reportWorkbook(report, "الكل", locale === "ar")).buffer);
      expect(wb.worksheets[0].getCell("A1").value).toBe(report.title);
      expect(JSON.stringify(report)).not.toMatch(/\{\w+\}|undefined|NaN/);
    });
  }

  it("writes money as pounds, every row, and a name that looks like a formula as text", async () => {
    await fx.db.update(students).set({ fullName: "=1+1" }).where(eq(students.id, b.id));
    const options = await reportOptions(fx.db, manager, miami);
    const q = parseReportQuery({ view: "debts", to: DEC.to }, manager, options, NOW)!;
    const report = await loadReport(fx.db, manager, miami, q, options, dicts.en, "en", NOW);
    expect(report.figures.map((f) => f.value)).toEqual([35_000, 3]);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load((await reportWorkbook(report, "Miami", false)).buffer);
    const rows = (wb.worksheets[0].getSheetValues() as unknown[][]).filter(Boolean).map((r) => r.slice(1));
    expect(rows).toContainEqual(["=1+1", b.code, expect.stringMatching(/^\d+$/), 200, 0, 200]);
  });
});

it("has the fixture's two branches", async () => {
  expect(await fx.db.select().from(centers)).toHaveLength(2);
  expect(await fx.db.select().from(groups)).toHaveLength(3);
});
