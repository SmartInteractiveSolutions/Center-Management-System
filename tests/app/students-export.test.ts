import ExcelJS from "exceljs";
import { eq } from "drizzle-orm";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { charges, enrollments, parents, paymentRequirements, students, termCleanups } from "@/db/schema";
import ar from "@/i18n/dictionaries/ar.json";
import { cairoDate } from "@/lib/cairo-today";
import type { Actor } from "@/server/actor";
import type { CenterScope } from "@/server/scope";
import { collectPayment } from "@/server/payments/collect";
import { deleteStudent, setStudentActive } from "@/server/students/students";
import { PERMISSIONS } from "@/lib/permissions";
import { createFixture, makeActor, makeGroup, makeParent, makeStudent, type Fixture } from "../helpers/fixtures";
import { testScope } from "../helpers/scope";

const h = vi.hoisted(() => ({
  fx: null as unknown as Fixture,
  actor: null as Actor | null,
  scope: null as unknown as CenterScope,
}));

vi.mock("server-only", () => ({}));
vi.mock("@/db/client", () => ({
  get db() {
    return h.fx.db;
  },
}));
vi.mock("@/server/log", () => ({ logServerError: vi.fn() }));
// The real route runs; only the request's session lookups are replaced.
vi.mock("@/server/session", () => ({
  getActor: async () => h.actor,
  getCenterScope: async () => h.scope,
}));

import { GET } from "@/app/api/students/export/route";

const call = (center: string) => GET(new Request(`http://localhost/api/students/export?center=${center}`));

let owner: Actor;
let staff: Actor;
let seoufManager: Actor;
let miami: CenterScope;
let seouf: CenterScope;
let all: CenterScope;

beforeAll(async () => {
  h.fx = await createFixture();
  const fx = h.fx;
  owner = await makeActor(fx, { role: "owner", username: "owner1" });
  staff = await makeActor(fx, { role: "staff", center: "miami", username: "mstaff", permissions: [...PERMISSIONS] });
  seoufManager = await makeActor(fx, { role: "manager", center: "seouf", username: "smanager" });
  miami = await testScope(fx, fx.miamiId);
  seouf = await testScope(fx, fx.seoufId);
  all = await testScope(fx, "all");

  const group = await makeGroup(fx, "miami");
  const family = await makeParent(fx, "miami", { name: "أسرة أحمد", phone: "01011110001" });
  await fx.db.update(parents).set({ phone2: "01211110001" }).where(eq(parents.id, family.id));
  const ahmed = await makeStudent(fx, "miami", { name: "أحمد", parentId: family.id, levelId: group.levelId });
  await fx.db.update(students).set({ phone: "01099990001" }).where(eq(students.id, ahmed.id));
  await fx.db
    .insert(enrollments)
    .values({ centerId: fx.miamiId, studentId: ahmed.id, groupId: group.id, startDate: "2026-09-01" });
  const [book] = await fx.db
    .insert(paymentRequirements)
    .values({ centerId: fx.miamiId, title: "كتاب", amount: 6000, target: "students", dueDate: "2026-09-01" })
    .returning();
  await fx.db.insert(charges).values({
    centerId: fx.miamiId,
    studentId: ahmed.id,
    kind: "requirement",
    requirementId: book.id,
    amount: 6000,
    dueDate: "2026-09-01",
  });
  const inactive = await makeStudent(fx, "miami", { name: "إيمان", parentId: family.id, levelId: group.levelId });
  await collectPayment(fx.db, owner, miami, { studentId: inactive.id, amount: 2550 });
  await setStudentActive(fx.db, owner, miami, inactive.id, false);
  const deleted = await makeStudent(fx, "miami", { name: "داليا" });
  await deleteStudent(fx.db, owner, miami, deleted.id);
  // A deleted family is in the file too, marked: the clean-up hides (and the purge erases) it.
  const gone = await makeParent(fx, "miami", { name: "أسرة قديمة", phone: "01011110009" });
  await fx.db.update(parents).set({ deletedAt: new Date() }).where(eq(parents.id, gone.id));
  // A student hidden by an earlier clean-up is never exported.
  const hidden = await makeStudent(fx, "miami", { name: "مخفي" });
  const [cleanup] = await fx.db
    .insert(termCleanups)
    .values({ centerId: fx.miamiId, purgeAfter: new Date(Date.now() + 7 * 864e5) })
    .returning();
  await fx.db.update(students).set({ cleanupId: cleanup.id }).where(eq(students.id, hidden.id));
  await fx.db.update(parents).set({ cleanupId: cleanup.id }).where(eq(parents.id, hidden.parentId));
  await makeStudent(fx, "seouf", { name: "سيف" });
});

async function sheets(res: Response) {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(Buffer.from(await res.arrayBuffer()) as never);
  const rows = (name: string) => {
    const ws = wb.getWorksheet(name)!;
    const out: unknown[][] = [];
    ws.eachRow((row) => out.push((row.values as unknown[]).slice(1)));
    return out;
  };
  return { names: wb.worksheets.map((w) => w.name), rows };
}

describe("GET /api/students/export", () => {
  it("export returns xlsx with both sheets for an owner; 404 for staff and for another branch", async () => {
    h.actor = owner;
    h.scope = miami;
    const res = await call(h.fx.miamiId);
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toBe("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
    expect(res.headers.get("Cache-Control")).toContain("no-store");
    expect(res.headers.get("Content-Disposition")).toBe(
      `attachment; filename="students-miami-${cairoDate(new Date())}.xlsx"`,
    );
    const { names, rows } = await sheets(res);
    const t = ar.studentsExport;
    expect(names).toEqual([t.studentsSheet, t.parentsSheet]);
    expect(names).toEqual(["الطلاب", "أولياء الأمور"]);

    const studentRows = rows(t.studentsSheet);
    expect(studentRows[0]).toEqual([
      t.id,
      t.name,
      t.level,
      t.groups,
      t.parentName,
      t.parentPhone,
      t.parentPhone2,
      t.studentPhone,
      t.status,
      t.owes,
      t.credit,
    ]);
    expect([t.owes, t.credit]).toEqual(["عليه", "رصيد"]);
    // In pounds, as numbers: what each owes and the credit they hold.
    expect(studentRows.slice(1).map((r) => [r[9], r[10]])).toEqual([
      [60, 0],
      [0, 25.5],
      [0, 0],
    ]);
    // By name: inactive and deleted ones included and marked (what the clean-up hides);
    // a student an earlier clean-up hid is left out.
    expect(studentRows.slice(1).map((r) => [r[1], r[8]])).toEqual([
      ["أحمد", t.active],
      ["إيمان", t.inactive],
      ["داليا", t.deleted],
    ]);
    expect(t.deleted).toBe("محذوف");
    const ahmed = studentRows[1];
    expect(ahmed[0]).toMatch(/^M-\d{6}$/);
    expect(ahmed[3]).toEqual(expect.stringContaining(" – "));
    expect(ahmed.slice(4, 8)).toEqual(["أسرة أحمد", "01011110001", "01211110001", "01099990001"]);
    // Phones stay text, so the leading zero is kept.
    expect(typeof ahmed[5]).toBe("string");

    const parentRows = rows(t.parentsSheet);
    expect(parentRows[0]).toEqual([t.parent, t.phone, t.phone2, t.children, t.status]);
    const family = parentRows.find((r) => r[0] === "أسرة أحمد")!;
    // A family that isn't deleted has an empty status.
    expect(family).toEqual(["أسرة أحمد", "01011110001", "01211110001", 2, ""]);
    expect(parentRows.find((r) => r[0] === "أسرة قديمة")).toEqual(["أسرة قديمة", "01011110009", "", 0, t.deleted]);
    // The deleted student's family counts that student; the hidden student's family is left out.
    expect(parentRows.slice(1)).toHaveLength(3);
    expect(parentRows.slice(1).find((r) => r[0] !== "أسرة أحمد" && r[0] !== "أسرة قديمة")?.[3]).toBe(1);

    // The owner in "All branches" may export any branch.
    h.scope = all;
    expect((await call(h.fx.seoufId)).status).toBe(200);
  });

  it("404 for staff (whatever they hold), another branch, a bad id or no session; never cached", async () => {
    const cases: [Actor | null, CenterScope, string][] = [
      [staff, miami, h.fx.miamiId],
      [seoufManager, seouf, h.fx.miamiId],
      [owner, seouf, h.fx.miamiId],
      [owner, miami, "not-a-uuid"],
      [owner, miami, ""],
      [null, miami, h.fx.miamiId],
    ];
    for (const [actor, scope, center] of cases) {
      h.actor = actor;
      h.scope = scope;
      const res = await call(center);
      expect(res.status, `${actor?.username ?? "none"} ${center}`).toBe(404);
      expect(res.headers.get("Cache-Control")).toContain("no-store");
      expect(await res.arrayBuffer()).toHaveProperty("byteLength", 0);
    }
  });
});
