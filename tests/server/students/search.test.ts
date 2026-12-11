import { eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { studentCards, students, termCleanups } from "@/db/schema";
import { ForbiddenError } from "@/lib/errors";
import type { Actor } from "@/server/actor";
import type { CenterScope } from "@/server/scope";
import { dashboardCounts, searchStudents } from "@/server/students/search";
import { createFixture, makeActor, makeBatch, makeParent, makeStudent, type Fixture } from "../../helpers/fixtures";
import { testScope } from "../../helpers/scope";

let fx: Fixture;
let viewer: Actor;
let nobody: Actor;
let miami: CenterScope;
let seouf: CenterScope;
let all: CenterScope;
// The Arabic-layout M key types this letter (taa marbuta).
const TAA_MARBUTA = String.fromCharCode(0x0629);

beforeAll(async () => {
  fx = await createFixture();
  viewer = await makeActor(fx, { role: "staff", center: "miami", username: "sviewer", permissions: ["students.view"] });
  nobody = await makeActor(fx, { role: "staff", center: "miami", username: "snobody", permissions: ["rooms.view"] });
  miami = await testScope(fx, fx.miamiId);
  seouf = await testScope(fx, fx.seoufId);
  all = await testScope(fx, "all");
});

async function hide(...ids: string[]) {
  const [cleanup] = await fx.db
    .insert(termCleanups)
    .values({ centerId: fx.miamiId, purgeAfter: new Date(Date.now() + 7 * 864e5) })
    .returning();
  for (const id of ids) await fx.db.update(students).set({ cleanupId: cleanup.id }).where(eq(students.id, id));
}

describe("searchStudents", () => {
  it("finds by name and by 'ة-000123'; exact is set for a retired card's code (opens the student) and null for Seouf codes", async () => {
    const s = await makeStudent(fx, "miami", { name: "أسماء الجمل", code: "M-000123" });

    const byName = await searchStudents(fx.db, viewer, miami, "اسماء");
    expect(byName.results.map((r) => r.id)).toContain(s.id);
    expect(byName.exact).toBeNull();
    const row = byName.results.find((r) => r.id === s.id)!;
    expect(row.code).toBe("M-000123");
    expect(row.fullName).toBe("أسماء الجمل");
    expect(row.levelName).toBeTruthy();

    // A scanner on the Arabic layout types taa marbuta for the M key.
    const scanned = await searchStudents(fx.db, viewer, miami, `${TAA_MARBUTA}-000123`);
    expect(scanned.exact).toEqual({ studentId: s.id, retired: false });
    expect(scanned.results.map((r) => r.id)).toContain(s.id);
    expect((await searchStudents(fx.db, viewer, miami, "m000123")).exact).toEqual({ studentId: s.id, retired: false });

    // A retired card still opens its student.
    const [retired] = (await makeBatch(fx, "miami", 1)).codes;
    await fx.db
      .update(studentCards)
      .set({ status: "retired", studentId: s.id, assignedAt: new Date(), retiredReason: "lost", retiredAt: new Date() })
      .where(eq(studentCards.code, retired));
    const old = await searchStudents(fx.db, viewer, miami, retired);
    expect(old.exact).toEqual({ studentId: s.id, retired: true });
    expect(old.results.map((r) => r.id)).toEqual([s.id]);

    // Another branch's code is not found from this branch, in any form.
    const other = await makeStudent(fx, "seouf", { name: "طالب سيوف" });
    const seoufCode = await searchStudents(fx.db, viewer, miami, other.code);
    expect(seoufCode).toEqual({ exact: null, results: [] });
    expect((await searchStudents(fx.db, fx.developer, miami, other.code)).exact).toBeNull();
    expect((await searchStudents(fx.db, fx.developer, seouf, other.code)).exact).toEqual({ studentId: other.id, retired: false });
    expect((await searchStudents(fx.db, fx.developer, all, other.code)).exact).toEqual({ studentId: other.id, retired: false });
  });

  it("flags exact as retired when the scanned card is the student's retired one, even if it is their own ID", async () => {
    const s = await makeStudent(fx, "miami", { name: "طالب الكارت المفقود" });
    expect((await searchStudents(fx.db, viewer, miami, s.code)).exact).toEqual({ studentId: s.id, retired: false });
    await fx.db
      .update(studentCards)
      .set({ status: "retired", retiredReason: "lost", retiredAt: new Date() })
      .where(eq(studentCards.id, s.cardId));
    expect((await searchStudents(fx.db, viewer, miami, s.code)).exact).toEqual({ studentId: s.id, retired: true });
  });

  it("finds by the parent's phone, in any typed form", async () => {
    const parent = await makeParent(fx, "miami", { name: "ولي أمر هاتف", phone: "01055512345" });
    const s = await makeStudent(fx, "miami", { name: "طالب الهاتف", parentId: parent.id });
    for (const q of ["01055512345", "+20 10 5551 2345", "٠١٠٥٥٥١٢٣٤٥"]) {
      expect((await searchStudents(fx.db, viewer, miami, q)).results.map((r) => r.id)).toContain(s.id);
    }
  });

  it("needs students.view; blank queries find nothing", async () => {
    await expect(searchStudents(fx.db, nobody, miami, "x")).rejects.toBeInstanceOf(ForbiddenError);
    expect(await searchStudents(fx.db, viewer, miami, "   ")).toEqual({ exact: null, results: [] });
  });

  it("puts the branch and visibility filters before the limit", async () => {
    // Names sort by name: the matches to drop come first, the one to keep last.
    for (let i = 0; i < 5; i++) await makeStudent(fx, "seouf", { name: `قمر ${i} سيوف` });
    const inactive = await Promise.all([0, 1, 2].map((i) => makeStudent(fx, "miami", { name: `قمر ${i} غير نشط` })));
    const deleted = await Promise.all([0, 1, 2].map((i) => makeStudent(fx, "miami", { name: `قمر ${i} محذوف` })));
    const hidden = await Promise.all([0, 1, 2].map((i) => makeStudent(fx, "miami", { name: `قمر ${i} مخفي` })));
    for (const s of inactive) await fx.db.update(students).set({ status: "inactive" }).where(eq(students.id, s.id));
    for (const s of deleted) await fx.db.update(students).set({ deletedAt: new Date() }).where(eq(students.id, s.id));
    await hide(...hidden.map((s) => s.id));
    const keep = await makeStudent(fx, "miami", { name: "قمر ي ظاهر" });

    const found = await searchStudents(fx.db, viewer, miami, "قمر", 2);
    expect(found.results.map((r) => r.id)).toEqual([keep.id]);
    const inAll = await searchStudents(fx.db, fx.developer, all, "قمر", 3);
    expect(inAll.results).toHaveLength(3);
    const ids = new Set([...inactive, ...deleted, ...hidden].map((s) => s.id));
    expect(inAll.results.some((r) => ids.has(r.id))).toBe(false);
  });
});

describe("searchStudents and dashboardCounts exclude inactive, deleted and clean-up-hidden students", () => {
  it("never list or count them; a scanned code opens an inactive or deleted one, never a hidden one", async () => {
    const before = (await dashboardCounts(fx.db, miami)).students;
    const live = await makeStudent(fx, "miami", { name: "نجمة ظاهرة" });
    const inactive = await makeStudent(fx, "miami", { name: "نجمة متوقفة" });
    const deleted = await makeStudent(fx, "miami", { name: "نجمة محذوفة" });
    const hidden = await makeStudent(fx, "miami", { name: "نجمة مخفية" });
    expect((await dashboardCounts(fx.db, miami)).students).toBe(before + 4);

    await fx.db.update(students).set({ status: "inactive" }).where(eq(students.id, inactive.id));
    await fx.db.update(students).set({ deletedAt: new Date() }).where(eq(students.id, deleted.id));
    await hide(hidden.id);

    expect((await dashboardCounts(fx.db, miami)).students).toBe(before + 1);
    const byName = await searchStudents(fx.db, viewer, miami, "نجمة");
    expect(byName.results.map((r) => r.id)).toEqual([live.id]);
    // The list stays active-only; the exact code opens the profile, which shows the state.
    for (const s of [inactive, deleted]) {
      expect(await searchStudents(fx.db, viewer, miami, s.code)).toEqual({
        exact: { studentId: s.id, retired: false },
        results: [],
      });
    }
    expect(await searchStudents(fx.db, viewer, miami, hidden.code)).toEqual({ exact: null, results: [] });
    expect((await searchStudents(fx.db, viewer, miami, live.code)).exact).toEqual({ studentId: live.id, retired: false });
  });

  it("a scanned code of another branch's inactive, deleted or hidden student opens nothing", async () => {
    const inactive = await makeStudent(fx, "seouf", { name: "سيوف متوقف" });
    const deleted = await makeStudent(fx, "seouf", { name: "سيوف محذوف" });
    const hidden = await makeStudent(fx, "seouf", { name: "سيوف مخفي" });
    await fx.db.update(students).set({ status: "inactive" }).where(eq(students.id, inactive.id));
    await fx.db.update(students).set({ deletedAt: new Date() }).where(eq(students.id, deleted.id));
    const [cleanup] = await fx.db
      .insert(termCleanups)
      .values({ centerId: fx.seoufId, purgeAfter: new Date(Date.now() + 7 * 864e5) })
      .returning();
    await fx.db.update(students).set({ cleanupId: cleanup.id }).where(eq(students.id, hidden.id));
    for (const s of [inactive, deleted, hidden]) {
      expect((await searchStudents(fx.db, fx.developer, miami, s.code)).exact, s.code).toBeNull();
    }
    // In its own branch, the inactive and deleted ones open; the hidden one never does.
    expect((await searchStudents(fx.db, fx.developer, seouf, inactive.code)).exact).toEqual({
      studentId: inactive.id,
      retired: false,
    });
    expect((await searchStudents(fx.db, fx.developer, all, deleted.code)).exact).toEqual({
      studentId: deleted.id,
      retired: false,
    });
    expect((await searchStudents(fx.db, fx.developer, seouf, hidden.code)).exact).toBeNull();
  });

  it("counts one branch, and all branches together", async () => {
    const m = (await dashboardCounts(fx.db, miami)).students;
    const s = (await dashboardCounts(fx.db, seouf)).students;
    expect((await dashboardCounts(fx.db, all)).students).toBe(m + s);
  });
});
