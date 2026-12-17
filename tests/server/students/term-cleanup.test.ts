import { and, eq, inArray } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";
import {
  account,
  activityLog,
  centers,
  charges,
  enrollments,
  parents,
  paymentRequirements,
  session,
  studentCards,
  students,
  termCleanups,
  user,
} from "@/db/schema";
import { ForbiddenError, NotFoundError, ValidationError } from "@/lib/errors";
import type { Actor } from "@/server/actor";
import type { CenterScope } from "@/server/scope";
import { collectPayment } from "@/server/payments/collect";
import { createCardBatch, lookupCard } from "@/server/students/cards";
import { groupOccupancy, groupRoster } from "@/server/students/enrollments";
import { setLinkedLoginActive } from "@/server/students/logins";
import { DEACTIVATED_REASON } from "@/server/accounts";
import { STUDENT_DELETED_REASON, STUDENT_INACTIVE_REASON, TERM_CLEANUP_REASON } from "@/server/students/login-bans";
import { deleteParent, listParents, updateParent } from "@/server/students/parents";
import { dashboardCounts, searchStudents } from "@/server/students/search";
import { deleteStudent, listStudents, registerStudent, setStudentActive } from "@/server/students/students";
import {
  CleanupClashError,
  listTermCleanups,
  purgeTermCleanups,
  startTermCleanup,
  termCleanupPreview,
  undoTermCleanup,
} from "@/server/students/term-cleanup";
import {
  createFixture,
  makeActor,
  makeBatch,
  makeGroup,
  makeLogin,
  makeParent,
  makeStudent,
  type Fixture,
  type MadeStudent,
} from "../../helpers/fixtures";
import { testScope } from "../../helpers/scope";

// The purge logs a clean-up it couldn't erase; keep the output quiet and check the call.
const log = vi.hoisted(() => ({ logServerError: vi.fn() }));
vi.mock("@/server/log", () => log);

const DAY = 24 * 60 * 60 * 1000;

async function failure(p: Promise<unknown>) {
  const err = await p.then(() => null, (e: unknown) => e);
  expect(err).not.toBeNull();
  return err;
}

type World = {
  fx: Fixture;
  owner: Actor;
  miami: CenterScope;
  seouf: CenterScope;
  all: CenterScope;
  groupId: string;
  /** Active, enrolled, with a login and a parent login (the parent is shared with `inactive`). */
  active: MadeStudent;
  inactive: MadeStudent;
  /** Soft-deleted, with a login (banned `student-deleted`). */
  deleted: MadeStudent;
  /** Active, with a login staff deactivated (`deactivated`). */
  staffDeactivated: MadeStudent;
  /** Active, holding a new card after an old one was retired as lost. */
  swapped: MadeStudent;
  lostCardCode: string;
  /** A parent soft-deleted before the clean-up, with no students. */
  deletedParentId: string;
  activeLogin: string;
  parentLogin: string;
  deletedLogin: string;
  deactivatedLogin: string;
  seoufStudent: MadeStudent;
  seoufLogin: string;
  miamiName: string;
};

/** A fresh database with a Miami branch full of cases, and one Seouf student. */
async function world(): Promise<World> {
  const fx = await createFixture();
  const owner = await makeActor(fx, { role: "owner", username: "owner1" });
  const miami = await testScope(fx, fx.miamiId);
  const seouf = await testScope(fx, fx.seoufId);
  const all = await testScope(fx, "all");
  const group = await makeGroup(fx, "miami", { capacity: 20 });

  const family = await makeParent(fx, "miami", { name: "أسرة أحمد", phone: "01011110001" });
  const active = await makeStudent(fx, "miami", { name: "أحمد", parentId: family.id, levelId: group.levelId });
  const inactive = await makeStudent(fx, "miami", { name: "إيمان", parentId: family.id, levelId: group.levelId });
  const deleted = await makeStudent(fx, "miami", { name: "داليا" });
  const staffDeactivated = await makeStudent(fx, "miami", { name: "دينا" });
  const swapped = await makeStudent(fx, "miami", { name: "سامي" });
  await fx.db
    .insert(enrollments)
    .values({ centerId: fx.miamiId, studentId: active.id, groupId: group.id, startDate: "2026-09-01" });

  // `swapped` lost a card before: it stays retired as lost through start and undo.
  const [lostCardCode] = (await makeBatch(fx, "miami", 1)).codes;
  await fx.db
    .update(studentCards)
    .set({ status: "retired", retiredReason: "lost", studentId: swapped.id, assignedAt: new Date(), retiredAt: new Date() })
    .where(eq(studentCards.code, lostCardCode));

  const activeLogin = await makeLogin(fx, "miami", { studentId: active.id }, "kid.active");
  const parentLogin = await makeLogin(fx, "miami", { parentId: family.id }, "dad.active");
  const deletedLogin = await makeLogin(fx, "miami", { studentId: deleted.id }, "kid.deleted");
  const deactivatedLogin = await makeLogin(fx, "miami", { studentId: staffDeactivated.id }, "kid.deactivated");
  await setStudentActive(fx.db, owner, miami, inactive.id, false);
  await deleteStudent(fx.db, owner, miami, deleted.id);
  await setLinkedLoginActive(fx.db, owner, miami, "student", staffDeactivated.id, false);
  const gone = await makeParent(fx, "miami", { name: "ولي محذوف", phone: "01011110009" });
  await deleteParent(fx.db, owner, miami, gone.id);

  const seoufStudent = await makeStudent(fx, "seouf", { name: "سيف" });
  const seoufLogin = await makeLogin(fx, "seouf", { studentId: seoufStudent.id }, "kid.seouf");

  for (const [i, userId] of [activeLogin, deletedLogin, seoufLogin].entries()) {
    await fx.db
      .insert(session)
      .values({ id: `s${i}`, token: `t${i}`, userId, expiresAt: new Date(Date.now() + DAY), updatedAt: new Date() });
  }
  const [center] = await fx.db.select({ name: centers.name }).from(centers).where(eq(centers.id, fx.miamiId));
  return {
    fx,
    owner,
    miami,
    seouf,
    all,
    groupId: group.id,
    active,
    inactive,
    deleted,
    staffDeactivated,
    swapped,
    lostCardCode,
    deletedParentId: gone.id,
    activeLogin,
    parentLogin,
    deletedLogin,
    deactivatedLogin,
    seoufStudent,
    seoufLogin,
    miamiName: center.name,
  };
}

async function start(w: World): Promise<string> {
  return (await startTermCleanup(w.fx.db, w.owner, w.miami, { confirmName: w.miamiName })).id;
}

async function userRow(w: World, id: string) {
  const [row] = await w.fx.db.select().from(user).where(eq(user.id, id));
  return row;
}

async function cardOf(w: World, code: string) {
  const [row] = await w.fx.db.select().from(studentCards).where(eq(studentCards.code, code));
  return row;
}

const miamiStudents = (w: World) => [w.active, w.inactive, w.deleted, w.staffDeactivated, w.swapped];

describe("the money a clean-up would hide (spec 2026-12-14-payments-design §5.10)", () => {
  it("counts the students who owe and their total, inactive and deleted ones too; stored with the clean-up", async () => {
    const w = await world();
    const { fx, owner, miami } = w;
    const owed = async (s: MadeStudent, centerId: string, dueDate: string, amount: number) => {
      const [req] = await fx.db
        .insert(paymentRequirements)
        .values({ centerId, title: "كتاب", amount, target: "students", dueDate })
        .returning();
      await fx.db
        .insert(charges)
        .values({ centerId, studentId: s.id, kind: "requirement", requirementId: req.id, amount, dueDate });
    };
    await owed(w.active, fx.miamiId, "2026-09-01", 6000);
    await owed(w.active, fx.miamiId, "2026-10-01", 1000);
    await owed(w.deleted, fx.miamiId, "2026-09-01", 2500);
    await owed(w.inactive, fx.miamiId, "2027-03-01", 9000); // not due yet
    await owed(w.seoufStudent, fx.seoufId, "2026-09-01", 4000);

    const now = new Date("2026-12-14T08:00:00Z");
    expect(await termCleanupPreview(fx.db, owner, miami, now)).toMatchObject({ students: 5, owing: 2, owingTotal: 9500 });

    // Paid in part: less owed; the rest stays on the student's fees.
    await collectPayment(fx.db, owner, miami, { studentId: w.active.id, amount: 6500 }, now);
    expect(await termCleanupPreview(fx.db, owner, miami, now)).toMatchObject({ owing: 2, owingTotal: 3000 });

    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(now);
    try {
      const id = await start(w);
      const [row] = await listTermCleanups(fx.db, owner, miami, now);
      expect(row).toMatchObject({ id, counts: { owing: 2, owingTotal: 3000 } });
    } finally {
      vi.useRealTimers();
    }
    expect(await termCleanupPreview(fx.db, owner, miami, now)).toMatchObject({ owing: 0, owingTotal: 0 });
  });

  it("a clean-up started before payments never counted who owes: null, not 0", async () => {
    const w = await world();
    const { fx, owner, miami } = w;
    await fx.db
      .insert(termCleanups)
      .values({ centerId: fx.miamiId, purgeAfter: new Date(Date.now() + DAY), counts: { students: 3 } });
    const [row] = await listTermCleanups(fx.db, owner, miami);
    expect(row.counts).toMatchObject({ students: 3, parents: 0, owing: null, owingTotal: null });
  });
});

describe("startTermCleanup", () => {
  it("startTermCleanup hides every student and parent (lists, search, roster, lookup → retired/term), retires active cards, bans logins with term-cleanup; Seouf untouched", async () => {
    const w = await world();
    const { fx, owner, miami } = w;
    const expected = { students: 5, parents: 5, enrollments: 1, cards: 5, studentLogins: 3, parentLogins: 1, owing: 0, owingTotal: 0 };
    expect(await termCleanupPreview(fx.db, owner, miami)).toEqual(expected);
    // Visible before: the four not deleted (inactive included) and the dashboard's three active ones.
    expect((await listStudents(fx.db, owner, miami)).rows).toHaveLength(4);
    expect(await dashboardCounts(fx.db, miami)).toEqual({ students: 3 });

    const before = Date.now();
    const id = await start(w);

    // Hidden from every list, search, roster, count and lookup.
    expect((await listStudents(fx.db, owner, miami)).rows).toEqual([]);
    expect((await listStudents(fx.db, owner, miami, { status: "deleted" })).rows).toEqual([]);
    expect((await listParents(fx.db, owner, miami)).rows).toEqual([]);
    for (const s of miamiStudents(w)) {
      expect(await searchStudents(fx.db, owner, miami, s.code)).toEqual({ exact: null, results: [] });
      expect(await lookupCard(fx.db, owner, miami, s.code)).toEqual({
        kind: "retired",
        code: s.code,
        reason: "term",
        studentId: null,
        studentName: null,
        currentCode: null,
      });
    }
    expect((await searchStudents(fx.db, owner, miami, "أحمد")).results).toEqual([]);
    expect(await groupRoster(fx.db, owner, miami, w.groupId)).toEqual([]);
    expect((await groupOccupancy(fx.db, miami, [w.groupId])).get(w.groupId)).toEqual({ enrolled: 0, capacity: 20 });
    expect(await dashboardCounts(fx.db, miami)).toEqual({ students: 0 });
    expect(await termCleanupPreview(fx.db, owner, miami)).toEqual({
      students: 0,
      parents: 0,
      enrollments: 0,
      cards: 0,
      studentLogins: 0,
      parentLogins: 0,
      owing: 0,
      owingTotal: 0,
    });

    // Every student (inactive and deleted too) and parent (deleted too) carries the clean-up.
    const hidden = await fx.db.select({ cleanupId: students.cleanupId }).from(students).where(eq(students.centerId, fx.miamiId));
    expect(hidden.map((r) => r.cleanupId)).toEqual(Array(5).fill(id));
    const hiddenParents = await fx.db.select({ cleanupId: parents.cleanupId }).from(parents).where(eq(parents.centerId, fx.miamiId));
    expect(hiddenParents.map((r) => r.cleanupId)).toEqual(Array(5).fill(id));

    // Active cards retired as term, still linked; the lost card stays lost; the enrolment stays.
    for (const s of miamiStudents(w)) {
      expect(await cardOf(w, s.code), s.code).toMatchObject({ status: "retired", retiredReason: "term", studentId: s.id });
    }
    expect(await cardOf(w, w.lostCardCode)).toMatchObject({ status: "retired", retiredReason: "lost", studentId: w.swapped.id });
    expect(await fx.db.select().from(enrollments).where(eq(enrollments.studentId, w.active.id))).toHaveLength(1);

    // Unbanned logins banned as term-cleanup; others keep their reason (R21); all signed out.
    expect(await userRow(w, w.activeLogin)).toMatchObject({ banned: true, banReason: TERM_CLEANUP_REASON });
    expect(await userRow(w, w.parentLogin)).toMatchObject({ banned: true, banReason: TERM_CLEANUP_REASON });
    expect(await userRow(w, w.deletedLogin)).toMatchObject({ banned: true, banReason: STUDENT_DELETED_REASON });
    expect(await userRow(w, w.deactivatedLogin)).toMatchObject({ banned: true, banReason: DEACTIVATED_REASON });
    expect(await fx.db.select().from(session).where(inArray(session.userId, [w.activeLogin, w.deletedLogin]))).toEqual([]);

    // The clean-up row, its counts and its log.
    const [row] = await fx.db.select().from(termCleanups).where(eq(termCleanups.id, id));
    expect(row).toMatchObject({ centerId: fx.miamiId, createdBy: owner.userId, undoneAt: null, counts: expected });
    expect(row.purgeAfter.getTime() - row.createdAt.getTime()).toBe(7 * DAY);
    expect(row.createdAt.getTime()).toBeGreaterThanOrEqual(before - 1000);
    const log = await fx.db.select().from(activityLog).where(eq(activityLog.entityId, id));
    expect(log).toHaveLength(1);
    expect(log[0]).toMatchObject({ action: "term_cleanup.start", userId: owner.userId, centerId: fx.miamiId });
    const listed = await listTermCleanups(fx.db, owner, miami, new Date(row.createdAt.getTime() + DAY / 2));
    expect(listed).toEqual([
      expect.objectContaining({ id, status: "pending", counts: expected, daysLeft: 7, undoneAt: null, createdByName: "owner1" }),
    ]);
    expect(await listTermCleanups(fx.db, owner, w.seouf)).toEqual([]);

    // Seouf untouched.
    expect((await listStudents(fx.db, owner, w.seouf)).rows.map((s) => s.id)).toEqual([w.seoufStudent.id]);
    expect(await cardOf(w, w.seoufStudent.code)).toMatchObject({ status: "active", studentId: w.seoufStudent.id });
    expect((await userRow(w, w.seoufLogin)).banned).not.toBe(true);
    expect(await fx.db.select().from(session).where(eq(session.userId, w.seoufLogin))).toHaveLength(1);
    expect(await dashboardCounts(fx.db, w.seouf)).toEqual({ students: 1 });
  });

  it("a second start while one is pending → cleanupPending; a wrong name → confirmName field error; staff and scope all → refused", async () => {
    const w = await world();
    const { fx, owner, miami } = w;
    const staff = await makeActor(fx, {
      role: "staff",
      center: "miami",
      username: "mstaff",
      permissions: ["students.view", "students.add", "students.edit", "students.delete", "parents.view", "parents.delete"],
    });
    const manager = await makeActor(fx, { role: "manager", center: "miami", username: "mmanager" });

    const wrong = await failure(startTermCleanup(fx.db, owner, miami, { confirmName: "Miami?" }));
    expect(wrong).toBeInstanceOf(ValidationError);
    expect((wrong as ValidationError).payload.code).toBe("invalid");
    expect((wrong as ValidationError).fieldErrors).toEqual({ confirmName: { code: "confirmName" } });
    expect(await failure(startTermCleanup(fx.db, owner, miami, {}))).toBeInstanceOf(ValidationError);
    expect(await failure(startTermCleanup(fx.db, staff, miami, { confirmName: w.miamiName }))).toBeInstanceOf(ForbiddenError);
    expect(await failure(termCleanupPreview(fx.db, staff, miami))).toBeInstanceOf(ForbiddenError);
    expect(await failure(listTermCleanups(fx.db, staff, miami))).toBeInstanceOf(ForbiddenError);
    const allErr = await failure(startTermCleanup(fx.db, owner, w.all, { confirmName: w.miamiName }));
    expect(allErr).toBeInstanceOf(ForbiddenError);
    expect((allErr as ForbiddenError).payload.code).toBe("chooseBranch");
    expect(await failure(termCleanupPreview(fx.db, owner, w.all))).toBeInstanceOf(ForbiddenError);
    expect(await fx.db.select().from(termCleanups)).toEqual([]);
    expect((await listStudents(fx.db, owner, miami)).rows).toHaveLength(4);

    // The English name works too, trimmed; a manager may run it.
    await fx.db.update(centers).set({ nameEn: "Miami" }).where(eq(centers.id, fx.miamiId));
    await startTermCleanup(fx.db, manager, miami, { confirmName: "  Miami " });
    const again = await failure(startTermCleanup(fx.db, owner, miami, { confirmName: w.miamiName }));
    expect(again).toBeInstanceOf(ValidationError);
    expect((again as ValidationError).payload.code).toBe("cleanupPending");
    expect(await fx.db.select().from(termCleanups)).toHaveLength(1);
    // Seouf has its own clean-up.
    const [seoufCenter] = await fx.db.select({ name: centers.name }).from(centers).where(eq(centers.id, fx.seoufId));
    await startTermCleanup(fx.db, owner, w.seouf, { confirmName: seoufCenter.name });
    expect(await fx.db.select().from(termCleanups)).toHaveLength(2);
  });

  it("new registrations during the window are separate students with new IDs; the old cards stay retired", async () => {
    const w = await world();
    const { fx, owner, miami } = w;
    await start(w);
    const [fresh] = (await makeBatch(fx, "miami", 1)).codes;
    // The returning family's phone is free again while it is hidden.
    const result = await registerStudent(fx.db, owner, miami, {
      code: fresh,
      fullName: "أحمد",
      levelId: w.active.levelId,
      parent: { mode: "new", name: "أسرة أحمد", phone: "01011110001" },
      groups: [{ groupId: w.groupId }],
    });
    expect(result.id).not.toBe(w.active.id);
    expect(result.code).toBe(fresh);
    expect(result.code).not.toBe(w.active.code);
    const old = await failure(
      registerStudent(fx.db, owner, miami, {
        code: w.active.code,
        fullName: "أحمد",
        levelId: w.active.levelId,
        parent: { mode: "new", name: "حد", phone: "01011110077" },
        groups: [],
      }),
    );
    expect((old as ValidationError).payload.code).toBe("cardRetired");
    expect(await cardOf(w, w.active.code)).toMatchObject({ status: "retired", retiredReason: "term", studentId: w.active.id });
    expect((await listStudents(fx.db, owner, miami)).rows.map((s) => s.id)).toEqual([result.id]);
    expect(await groupRoster(fx.db, owner, miami, w.groupId)).toHaveLength(1);
    expect(await dashboardCounts(fx.db, miami)).toEqual({ students: 1 });
  });
});

describe("undoTermCleanup", () => {
  it("undo restores students, parents, cards (active again) and lifts only term-cleanup bans", async () => {
    const w = await world();
    const { fx, owner, miami } = w;
    const id = await start(w);
    const [row] = await fx.db.select().from(termCleanups).where(eq(termCleanups.id, id));
    await undoTermCleanup(fx.db, owner, miami, id, new Date(row.purgeAfter.getTime() - 1));

    expect(await fx.db.select().from(students).where(eq(students.cleanupId, id))).toEqual([]);
    expect(await fx.db.select().from(parents).where(eq(parents.cleanupId, id))).toEqual([]);
    expect((await listStudents(fx.db, owner, miami)).rows).toHaveLength(4);
    expect((await listStudents(fx.db, owner, miami, { status: "inactive" })).rows.map((s) => s.id)).toEqual([w.inactive.id]);
    expect((await listStudents(fx.db, owner, miami, { status: "deleted" })).rows.map((s) => s.id)).toEqual([w.deleted.id]);
    expect((await listParents(fx.db, owner, miami)).rows).toHaveLength(4);
    const [gone] = await fx.db.select().from(parents).where(eq(parents.id, w.deletedParentId));
    expect(gone.deletedAt).not.toBeNull();
    expect(await dashboardCounts(fx.db, miami)).toEqual({ students: 3 });
    expect((await groupRoster(fx.db, owner, miami, w.groupId)).map((r) => r.studentId)).toEqual([w.active.id]);
    expect((await searchStudents(fx.db, owner, miami, w.active.code)).exact).toEqual({ studentId: w.active.id, retired: false });

    for (const s of miamiStudents(w)) {
      expect(await cardOf(w, s.code), s.code).toMatchObject({ status: "active", retiredReason: null, retiredAt: null, studentId: s.id });
    }
    expect(await cardOf(w, w.lostCardCode)).toMatchObject({ status: "retired", retiredReason: "lost", studentId: w.swapped.id });

    // R21: only the clean-up's own bans are lifted.
    expect(await userRow(w, w.activeLogin)).toMatchObject({ banned: false, banReason: null });
    expect(await userRow(w, w.parentLogin)).toMatchObject({ banned: false, banReason: null });
    expect(await userRow(w, w.deletedLogin)).toMatchObject({ banned: true, banReason: STUDENT_DELETED_REASON });
    expect(await userRow(w, w.deactivatedLogin)).toMatchObject({ banned: true, banReason: DEACTIVATED_REASON });

    const [after] = await fx.db.select().from(termCleanups).where(eq(termCleanups.id, id));
    expect(after.undoneBy).toBe(owner.userId);
    expect(after.undoneAt).not.toBeNull();
    const log = await fx.db
      .select({ action: activityLog.action })
      .from(activityLog)
      .where(eq(activityLog.entityId, id));
    expect(log.map((l) => l.action).sort()).toEqual(["term_cleanup.start", "term_cleanup.undo"]);
    expect((await listTermCleanups(fx.db, owner, miami)).map((c) => [c.status, c.undoneByName])).toEqual([["undone", "owner1"]]);

    // Undoing twice changes nothing; an undone clean-up is never purged; a new one may start.
    await undoTermCleanup(fx.db, owner, miami, id);
    expect(await purgeTermCleanups(fx.db, new Date(Date.now() + 8 * DAY))).toEqual({ purged: 0, failed: 0 });
    expect((await listStudents(fx.db, owner, miami)).rows).toHaveLength(4);
    await start(w);
    expect((await listStudents(fx.db, owner, miami)).rows).toEqual([]);
  });

  it("a student made inactive keeps its own ban through start and undo", async () => {
    const w = await world();
    const { fx, owner, miami } = w;
    const inactiveLogin = await makeLogin(fx, "miami", { studentId: w.inactive.id }, "kid.inactive");
    await fx.db
      .update(user)
      .set({ banned: true, banReason: STUDENT_INACTIVE_REASON })
      .where(eq(user.id, inactiveLogin));
    const id = await start(w);
    expect(await userRow(w, inactiveLogin)).toMatchObject({ banned: true, banReason: STUDENT_INACTIVE_REASON });
    await undoTermCleanup(fx.db, owner, miami, id);
    expect(await userRow(w, inactiveLogin)).toMatchObject({ banned: true, banReason: STUDENT_INACTIVE_REASON });
  });

  it("undo is refused with cleanupClashes listing the phone when a returning family re-registered with the same phone", async () => {
    const w = await world();
    const { fx, owner, miami } = w;
    const id = await start(w);
    const [fresh] = (await makeBatch(fx, "miami", 1)).codes;
    // Re-registered with the phone typed another way; the deleted family's phone is no clash.
    const back = await registerStudent(fx.db, owner, miami, {
      code: fresh,
      fullName: "أحمد",
      levelId: w.active.levelId,
      parent: { mode: "new", name: "أسرة أحمد", phone: "+20 10 1111 0001" },
      groups: [],
    });
    await makeParent(fx, "miami", { name: "أسرة جديدة", phone: "01011110009" });

    const err = await failure(undoTermCleanup(fx.db, owner, miami, id));
    expect(err).toBeInstanceOf(CleanupClashError);
    expect((err as CleanupClashError).details.phones).toEqual(["01011110001"]);
    expect((err as CleanupClashError).payload).toEqual({
      code: "cleanupClashes",
      params: { phones: { list: ["01011110001"] } },
    });
    // Nothing changed.
    expect(await fx.db.select().from(students).where(eq(students.cleanupId, id))).toHaveLength(5);
    expect(await cardOf(w, w.active.code)).toMatchObject({ status: "retired", retiredReason: "term" });
    expect((await userRow(w, w.activeLogin)).banReason).toBe(TERM_CLEANUP_REASON);
    const [row] = await fx.db.select().from(termCleanups).where(eq(termCleanups.id, id));
    expect(row.undoneAt).toBeNull();

    // Staff change the new family's phone, then undo goes through.
    const [newFamily] = await fx.db
      .select({ id: students.parentId })
      .from(students)
      .where(eq(students.id, back.id));
    await updateParent(fx.db, owner, miami, newFamily.id, { name: "أسرة أحمد", phone: "01011110055" });
    await undoTermCleanup(fx.db, owner, miami, id);
    expect((await listStudents(fx.db, owner, miami)).rows).toHaveLength(5);
  });

  it("undo after purgeAfter → undoExpired", async () => {
    const w = await world();
    const { fx, owner, miami } = w;
    const id = await start(w);
    const [row] = await fx.db.select().from(termCleanups).where(eq(termCleanups.id, id));
    const err = await failure(undoTermCleanup(fx.db, owner, miami, id, row.purgeAfter));
    expect(err).toBeInstanceOf(ValidationError);
    expect((err as ValidationError).payload.code).toBe("undoExpired");
    expect(await fx.db.select().from(students).where(eq(students.cleanupId, id))).toHaveLength(5);
    // Another branch's scope, a malformed id and staff are refused before anything else.
    expect(await failure(undoTermCleanup(fx.db, owner, w.seouf, id))).toBeInstanceOf(NotFoundError);
    expect(await failure(undoTermCleanup(fx.db, owner, miami, "nope"))).toBeInstanceOf(NotFoundError);
    const staff = await makeActor(fx, { role: "staff", center: "miami", username: "mstaff", permissions: ["students.edit"] });
    expect(await failure(undoTermCleanup(fx.db, staff, miami, id))).toBeInstanceOf(ForbiddenError);
    // Past the window but not purged yet: waiting, not erased (and no undo).
    expect((await listTermCleanups(fx.db, owner, miami, row.purgeAfter))[0]).toMatchObject({
      status: "waiting",
      erasedAt: null,
      daysLeft: 0,
    });
  });
});

describe("purgeTermCleanups", () => {
  it("purgeTermCleanups after 7 days deletes students, parents, enrolments and users, keeps card rows retired with student_id null, is idempotent, and the next batch still continues numbering", async () => {
    const w = await world();
    const { fx, owner, miami } = w;
    const id = await start(w);
    const [row] = await fx.db.select().from(termCleanups).where(eq(termCleanups.id, id));
    // A family that came back in the window is not touched by the purge.
    const [fresh] = (await makeBatch(fx, "miami", 1)).codes;
    const back = await registerStudent(fx.db, owner, miami, {
      code: fresh,
      fullName: "أحمد",
      levelId: w.active.levelId,
      parent: { mode: "new", name: "أسرة أحمد", phone: "01011110001" },
      groups: [{ groupId: w.groupId }],
    });
    const hiddenLogins = [w.activeLogin, w.parentLogin, w.deletedLogin, w.deactivatedLogin];
    expect(await fx.db.select().from(account).where(inArray(account.userId, hiddenLogins))).toHaveLength(4);

    expect(await purgeTermCleanups(fx.db, new Date(row.purgeAfter.getTime() - 1))).toEqual({ purged: 0, failed: 0 });
    expect(await fx.db.select().from(students).where(eq(students.cleanupId, id))).toHaveLength(5);

    expect((await listTermCleanups(fx.db, owner, miami, row.purgeAfter))[0].status).toBe("waiting");
    expect(await purgeTermCleanups(fx.db, row.purgeAfter)).toEqual({ purged: 1, failed: 0 });
    expect(await fx.db.select().from(students).where(eq(students.centerId, fx.miamiId))).toEqual([
      expect.objectContaining({ id: back.id, cleanupId: null }),
    ]);
    expect((await fx.db.select().from(parents).where(eq(parents.centerId, fx.miamiId))).map((p) => p.phone)).toEqual([
      "01011110001",
    ]);
    expect(
      await fx.db
        .select()
        .from(enrollments)
        .where(inArray(enrollments.studentId, miamiStudents(w).map((s) => s.id))),
    ).toEqual([]);
    expect(await fx.db.select().from(enrollments).where(eq(enrollments.studentId, back.id))).toHaveLength(1);
    expect(await fx.db.select().from(user).where(inArray(user.id, hiddenLogins))).toEqual([]);
    expect(await fx.db.select().from(account).where(inArray(account.userId, hiddenLogins))).toEqual([]);
    expect(await fx.db.select().from(session).where(inArray(session.userId, hiddenLogins))).toEqual([]);

    for (const s of miamiStudents(w)) {
      expect(await cardOf(w, s.code), s.code).toMatchObject({ status: "retired", retiredReason: "term", studentId: null });
      expect(await lookupCard(fx.db, owner, miami, s.code)).toMatchObject({ kind: "retired", reason: "term", studentId: null });
    }
    expect(await cardOf(w, w.lostCardCode)).toMatchObject({ status: "retired", retiredReason: "lost", studentId: null });
    expect(await cardOf(w, fresh)).toMatchObject({ status: "active", studentId: back.id });

    const purgeLog = await fx.db
      .select()
      .from(activityLog)
      .where(and(eq(activityLog.entityId, id), eq(activityLog.action, "term_cleanup.purge")));
    expect(purgeLog).toHaveLength(1);
    expect(purgeLog[0]).toMatchObject({ userId: null, centerId: fx.miamiId, entity: "term_cleanup" });
    expect(purgeLog[0].details).toEqual({
      counts: { students: 5, parents: 5, enrollments: 1, cards: 6, logins: 4 },
    });

    // Idempotent: nothing left to do, no second log row.
    expect(await purgeTermCleanups(fx.db, new Date(row.purgeAfter.getTime() + DAY))).toEqual({ purged: 0, failed: 0 });
    expect(
      await fx.db.select().from(activityLog).where(and(eq(activityLog.entityId, id), eq(activityLog.action, "term_cleanup.purge"))),
    ).toHaveLength(1);
    const [erased] = await listTermCleanups(fx.db, owner, miami, row.purgeAfter);
    expect(erased).toMatchObject({ id, status: "erased", daysLeft: 0 });
    expect(erased.erasedAt).toEqual(purgeLog[0].createdAt);

    // Seouf untouched.
    expect(await cardOf(w, w.seoufStudent.code)).toMatchObject({ status: "active", studentId: w.seoufStudent.id });
    expect(await userRow(w, w.seoufLogin)).toBeDefined();

    // Numbering continues after the highest number ever issued: no ID comes back.
    const highest = Math.max(
      ...(await fx.db.select({ number: studentCards.number }).from(studentCards).where(eq(studentCards.centerId, fx.miamiId))).map(
        (c) => c.number,
      ),
    );
    const batch = await createCardBatch(fx.db, owner, miami, { count: 2 });
    expect(batch.firstCode).toBe(`M-${String(highest + 1).padStart(6, "0")}`);
  });

  it("the purge scrubs names and usernames from the log of everyone it erased; the rows, ids and actions stay", async () => {
    const w = await world();
    const { fx, owner, miami } = w;
    const id = await start(w);
    const [row] = await fx.db.select().from(termCleanups).where(eq(termCleanups.id, id));
    // A family that came back in the window, and Seouf, keep their names.
    const [fresh] = (await makeBatch(fx, "miami", 1)).codes;
    const back = await registerStudent(fx.db, owner, miami, {
      code: fresh,
      fullName: "أحمد",
      levelId: w.active.levelId,
      parent: { mode: "new", name: "أسرة أحمد", phone: "01011110001" },
      groups: [],
    });
    const [family] = await fx.db.select({ id: students.parentId }).from(students).where(eq(students.id, w.active.id));
    const logged = (entity: string, entityId: string, details: Record<string, unknown>) => ({
      centerId: fx.miamiId,
      action: "test.note",
      entity,
      entityId,
      details,
    });
    await fx.db.insert(activityLog).values([
      logged("student", w.active.id, { code: w.active.code, name: "أحمد", groups: 1 }),
      logged("parent", family.id, { name: "أسرة أحمد" }),
      logged("student", w.deleted.id, { kind: "student", username: "kid.deleted" }),
      logged("account", w.parentLogin, { username: "dad.active", name: "أسرة أحمد" }),
      { ...logged("student", w.seoufStudent.id, { name: "سيف" }), centerId: fx.seoufId },
    ]);
    const before = await fx.db.select().from(activityLog);

    expect(await purgeTermCleanups(fx.db, row.purgeAfter)).toEqual({ purged: 1, failed: 0 });
    const after = new Map((await fx.db.select().from(activityLog)).map((r) => [r.id, r]));
    // Every row is kept (plus the purge's own), with its ids and action.
    expect(after.size).toBe(before.length + 1);
    const erased = new Set([
      ...miamiStudents(w).map((s) => s.id),
      family.id,
      w.deletedParentId,
      w.activeLogin,
      w.parentLogin,
      w.deletedLogin,
      w.deactivatedLogin,
    ]);
    let scrubbed = 0;
    for (const b of before) {
      const a = after.get(b.id)!;
      expect(a).toMatchObject({ action: b.action, entity: b.entity, entityId: b.entityId, centerId: b.centerId });
      const { name, username, ...rest } = b.details as Record<string, unknown>;
      const personal = name !== undefined || username !== undefined;
      if (erased.has(b.entityId ?? "") && b.entity !== "term_cleanup") {
        expect(a.details, `${b.action} ${b.entity}`).toEqual(rest);
        if (personal) scrubbed++;
      } else {
        expect(a.details, `${b.action} ${b.entity}`).toEqual(b.details);
      }
    }
    // The inserted rows, plus the services' own (deleting the family «ولي محذوف», the deactivated login).
    expect(scrubbed).toBeGreaterThanOrEqual(6);
    const text = JSON.stringify([...after.values()].filter((r) => erased.has(r.entityId ?? "")).map((r) => r.details));
    for (const gone of ["ولي محذوف", "kid.deleted", "kid.deactivated", "dad.active", "أسرة أحمد"]) {
      expect(text).not.toContain(gone);
    }
    // The returning family's own log still names it; Seouf's row is untouched.
    const backLog = [...after.values()].filter((r) => r.entityId === back.id);
    expect(backLog[0]?.details).toMatchObject({ name: "أحمد" });
    expect([...after.values()].find((r) => r.entityId === w.seoufStudent.id)?.details).toEqual({ name: "سيف" });
  });

  it("one clean-up that fails is logged and rolled back; the others are still purged, and it is retried next run", async () => {
    const w = await world();
    const { fx, owner } = w;
    const miamiCleanup = await start(w);
    const [seoufCenter] = await fx.db.select({ name: centers.name }).from(centers).where(eq(centers.id, fx.seoufId));
    const seoufCleanup = (await startTermCleanup(fx.db, owner, w.seouf, { confirmName: seoufCenter.name })).id;
    // A visible student pointing at a hidden family (never made by the services): the
    // parent's RESTRICT key makes Miami's purge fail.
    const [hiddenFamily] = await fx.db.select({ id: students.parentId }).from(students).where(eq(students.id, w.active.id));
    const stray = await makeStudent(fx, "miami", { parentId: hiddenFamily.id });
    log.logServerError.mockClear();

    const later = new Date(Date.now() + 8 * DAY);
    expect(await purgeTermCleanups(fx.db, later)).toEqual({ purged: 1, failed: 1 });
    expect(log.logServerError).toHaveBeenCalledTimes(1);
    // Miami rolled back whole: still hidden, cards still linked, no purge row.
    expect(await fx.db.select().from(students).where(eq(students.cleanupId, miamiCleanup))).toHaveLength(5);
    expect(await cardOf(w, w.active.code)).toMatchObject({ studentId: w.active.id });
    expect(await userRow(w, w.activeLogin)).toBeDefined();
    const purgeRows = (cleanupId: string) =>
      fx.db
        .select()
        .from(activityLog)
        .where(and(eq(activityLog.entityId, cleanupId), eq(activityLog.action, "term_cleanup.purge")));
    expect(await purgeRows(miamiCleanup)).toEqual([]);
    // Seouf erased.
    expect(await fx.db.select().from(students).where(eq(students.centerId, fx.seoufId))).toEqual([]);
    expect(await purgeRows(seoufCleanup)).toHaveLength(1);

    // Fixed, the next run erases Miami.
    const fixed = await makeParent(fx, "miami", { name: "أسرة تانية", phone: "01011110088" });
    await fx.db.update(students).set({ parentId: fixed.id }).where(eq(students.id, stray.id));
    expect(await purgeTermCleanups(fx.db, later)).toEqual({ purged: 1, failed: 0 });
    expect(await purgeRows(miamiCleanup)).toHaveLength(1);
  });

  it("two purge runs at once erase and log a clean-up once", async () => {
    const w = await world();
    const { fx } = w;
    const id = await start(w);
    const later = new Date(Date.now() + 8 * DAY);
    const results = await Promise.all([purgeTermCleanups(fx.db, later), purgeTermCleanups(fx.db, later)]);
    expect(results.reduce((n, r) => n + r.purged, 0)).toBe(1);
    expect(results.every((r) => r.failed === 0)).toBe(true);
    expect(
      await fx.db.select().from(activityLog).where(and(eq(activityLog.entityId, id), eq(activityLog.action, "term_cleanup.purge"))),
    ).toHaveLength(1);
  });
});
