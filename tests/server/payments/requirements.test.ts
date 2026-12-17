import type { PGlite } from "@electric-sql/pglite";
import { and, asc, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import * as schema from "@/db/schema";
import {
  activityLog,
  charges,
  enrollments,
  groups,
  levels,
  paymentAllocations,
  paymentRequirements,
  paymentRequirementStudents,
  students,
  termCleanups,
} from "@/db/schema";
import type { Db } from "@/db/types";
import { ForbiddenError, NotFoundError, type AppError, type ValidationError } from "@/lib/errors";
import type { Permission } from "@/lib/permissions";
import type { Actor } from "@/server/actor";
import { collectContext, collectPayment } from "@/server/payments/collect";
import { adjustCharge, voidPayment, waiveCharge } from "@/server/payments/fixes";
import { readLedger } from "@/server/payments/ledger";
import {
  createRequirement,
  deleteRequirement,
  getRequirement,
  listRequirements,
  optIn,
  optOut,
  requirementOptions,
  updateRequirement,
  type RequirementInput,
  type RequirementOpened,
} from "@/server/payments/requirements";
import type { CenterScope } from "@/server/scope";
import { endEnrollment, enrollStudent } from "@/server/students/enrollments";
import { registerStudent, updateStudent } from "@/server/students/students";
import { createFixture, makeActor, makeBatch, makeGroup, makeStudent, type Fixture } from "../../helpers/fixtures";
import { testScope } from "../../helpers/scope";
import { closeTestDb } from "../../helpers/test-db";

// One-off charges (spec 2026-12-14-payments-design §5.8): who is charged at once and who later,
// optional ticks, edits, deletion next to money, permissions and branch isolation.

let fx: Fixture;
let owner: Actor;
let viewer: Actor;
let collector: Actor;
let editor: Actor;
let miami: CenterScope;
let seouf: CenterScope;
let all: CenterScope;

/** 2026-12-14 10:00 in Cairo. */
const NOW = new Date("2026-12-14T08:00:00Z");
const TODAY = "2026-12-14";

const staff = (username: string, permissions: Permission[]) =>
  makeActor(fx, { role: "staff", center: "miami", username, permissions });

beforeAll(async () => {
  fx = await createFixture();
  owner = await makeActor(fx, { role: "owner", username: "owner1" });
  viewer = await staff("rview", ["payments.view"]);
  collector = await staff("rcollect", ["payments.view", "payments.add"]);
  editor = await staff("redit", ["payments.view", "payments.edit"]);
  miami = await testScope(fx, fx.miamiId);
  seouf = await testScope(fx, fx.seoufId);
  all = await testScope(fx, "all");
});
afterAll(async () => {
  await closeTestDb(fx.db);
});
afterEach(() => {
  vi.useRealTimers();
});

/** The services that take no `now` read the clock. */
const pinClock = () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
};

// Groups of these tests are free, so only the one-off charges appear.
const group = (branch: "miami" | "seouf" = "miami", levelId?: string) =>
  makeGroup(fx, branch, { monthlyFee: 0, levelId });

async function enrol(studentId: string, groupId: string, start = "2026-09-01", end: string | null = null) {
  await fx.db.insert(enrollments).values({ centerId: fx.miamiId, studentId, groupId, startDate: start, endDate: end });
}

/** An active student with an open enrolment in `groupId`. */
async function member(groupId: string) {
  const s = await makeStudent(fx, "miami");
  await enrol(s.id, groupId);
  return s;
}

const deactivate = (id: string) => fx.db.update(students).set({ status: "inactive" }).where(eq(students.id, id));
const remove = (id: string) => fx.db.update(students).set({ deletedAt: new Date() }).where(eq(students.id, id));

async function hide(studentId: string) {
  const [cleanup] = await fx.db
    .insert(termCleanups)
    .values({ centerId: fx.miamiId, purgeAfter: new Date(Date.now() + 7 * 864e5) })
    .returning();
  await fx.db.update(students).set({ cleanupId: cleanup.id }).where(eq(students.id, studentId));
}

const input = (target: RequirementInput["target"], over: Partial<RequirementInput> = {}): RequirementInput => ({
  title: "كتاب المراجعة",
  amount: 5000,
  optional: false,
  dueDate: TODAY,
  target,
  ...over,
});
const forGroup = (groupId: string, over?: Partial<RequirementInput>) => input({ kind: "group", groupId }, over);
const forLevel = (levelId: string, over?: Partial<RequirementInput>) => input({ kind: "level", levelId }, over);
const forStudents = (studentIds: string[], over?: Partial<RequirementInput>) =>
  input({ kind: "students", studentIds }, over);

const create = (i: RequirementInput, actor = editor) => createRequirement(fx.db, actor, miami, i, NOW);

/** What an edit form opened now would show. */
async function opened(id: string): Promise<RequirementOpened> {
  const [r] = await fx.db.select().from(paymentRequirements).where(eq(paymentRequirements.id, id));
  const { title = "", amount = 1, groupId = null, levelId = null, dueDate = TODAY } = r ?? {};
  return { title, amount, groupId, levelId, dueDate };
}

const chargesOf = (requirementId: string) =>
  fx.db.select().from(charges).where(eq(charges.requirementId, requirementId)).orderBy(asc(charges.studentId));
const chargedIds = async (requirementId: string) => (await chargesOf(requirementId)).map((c) => c.studentId);
const ids = (...kids: { id: string }[]) => kids.map((k) => k.id).sort();

const pay = (studentId: string, amount: number, chargeIds?: string[]) =>
  collectPayment(fx.db, owner, miami, { studentId, amount, chargeIds }, NOW);
const ledgerOf = (studentId: string) => readLedger(fx.db, fx.miamiId, studentId, TODAY);

async function failure(p: Promise<unknown>): Promise<AppError> {
  try {
    await p;
  } catch (err) {
    return err as AppError;
  }
  throw new Error("expected a failure");
}
const code = async (p: Promise<unknown>) => (await failure(p)).payload?.code;

const logs = (action: string, entityId: string) =>
  fx.db
    .select()
    .from(activityLog)
    .where(and(eq(activityLog.action, action), eq(activityLog.entityId, entityId)));

describe("createRequirement: who is charged at once", () => {
  it("a group: its open and future enrolments only", async () => {
    const g = await group();
    const open = await member(g.id);
    const future = await makeStudent(fx, "miami");
    await enrol(future.id, g.id, "2027-01-10");
    const endsLater = await makeStudent(fx, "miami");
    await enrol(endsLater.id, g.id, "2026-09-01", "2026-12-20");
    const endedToday = await makeStudent(fx, "miami");
    await enrol(endedToday.id, g.id, "2026-09-01", TODAY);
    const neverRan = await makeStudent(fx, "miami");
    await enrol(neverRan.id, g.id, "2027-01-10", "2027-01-10");
    await deactivate((await member(g.id)).id);
    await remove((await member(g.id)).id);
    await hide((await member(g.id)).id);
    await member((await group()).id);

    const { id, charged } = await create(forGroup(g.id, { dueDate: "2026-12-30" }));
    expect(charged).toBe(3);
    const rows = await chargesOf(id);
    expect(rows.map((c) => c.studentId)).toEqual(ids(open, future, endsLater));
    expect(rows[0]).toMatchObject({
      kind: "requirement",
      amount: 5000,
      dueDate: "2026-12-30",
      centerId: fx.miamiId,
      enrollmentId: null,
      period: null,
      createdBy: editor.userId,
      waivedAt: null,
    });
    const [log] = await logs("requirement.create", id);
    expect(log).toMatchObject({ entity: "requirement", userId: editor.userId, centerId: fx.miamiId });
    expect(log.details).toMatchObject({ title: "كتاب المراجعة", amount: 5000, charged: 3, target: "group" });
  });

  it("a level: its active students, enrolled or not", async () => {
    const a = await makeStudent(fx, "miami");
    const b = await makeStudent(fx, "miami", { levelId: a.levelId });
    await deactivate((await makeStudent(fx, "miami", { levelId: a.levelId })).id);
    await makeStudent(fx, "miami");
    const { id, charged } = await create(forLevel(a.levelId));
    expect(charged).toBe(2);
    expect(await chargedIds(id)).toEqual(ids(a, b));
  });

  it("chosen students: exactly those, once each", async () => {
    const a = await makeStudent(fx, "miami");
    const b = await makeStudent(fx, "miami", { levelId: a.levelId });
    await makeStudent(fx, "miami", { levelId: a.levelId });
    const { id, charged } = await create(forStudents([a.id, b.id, a.id]));
    expect(charged).toBe(2);
    expect(await chargedIds(id)).toEqual(ids(a, b));
  });

  it("the student's credit pays the charge at once", async () => {
    const a = await makeStudent(fx, "miami");
    const b = await makeStudent(fx, "miami");
    await pay(a.id, 8000);
    await create(forStudents([a.id, b.id]));
    expect(await ledgerOf(a.id)).toMatchObject({ credit: 3000, owes: 0 });
    expect(await ledgerOf(b.id)).toMatchObject({ credit: 0, owes: 5000 });
  });

  it("an optional one charges nobody", async () => {
    const g = await group();
    await member(g.id);
    const { id, charged } = await create(forGroup(g.id, { optional: true }));
    expect(charged).toBe(0);
    expect(await chargesOf(id)).toEqual([]);
  });

  it("another branch's, an unknown or a malformed target is not found, and nothing is left behind", async () => {
    const before = await fx.db.$count(paymentRequirements);
    const g = await group("seouf");
    const s = await makeStudent(fx, "seouf");
    const here = await makeStudent(fx, "miami");
    const gone = await makeStudent(fx, "miami");
    await remove(gone.id);
    const hidden = await makeStudent(fx, "miami");
    await hide(hidden.id);
    const targets: RequirementInput["target"][] = [
      { kind: "group", groupId: g.id },
      { kind: "group", groupId: "nope" },
      { kind: "level", levelId: g.levelId },
      { kind: "students", studentIds: [here.id, s.id] },
      { kind: "students", studentIds: [here.id, "nope"] },
      { kind: "students", studentIds: [here.id, gone.id] },
      { kind: "students", studentIds: [here.id, hidden.id] },
    ];
    for (const t of targets) expect(await failure(create(input(t)))).toBeInstanceOf(NotFoundError);
    expect(await fx.db.$count(paymentRequirements)).toBe(before);
  });

  it("a chosen student who was deactivated meanwhile is named, not skipped", async () => {
    const a = await makeStudent(fx, "miami", { name: "عمر خالد" });
    await deactivate(a.id);
    const err = (await failure(create(forStudents([a.id])))) as ValidationError;
    expect(err.fieldErrors?.target).toEqual({ code: "studentsInactive", params: { names: { list: ["عمر خالد"] } } });
  });

  it("validates the title, amount, due date and the number of students", async () => {
    const a = await makeStudent(fx, "miami");
    const many = Array.from({ length: 501 }, () => crypto.randomUUID());
    const bad: [Partial<RequirementInput>, string, string][] = [
      [{ title: "   " }, "title", "required"],
      [{ title: "x".repeat(81) }, "title", "tooLong"],
      [{ amount: 0 }, "amount", "invalidAmount"],
      [{ amount: 1.5 }, "amount", "invalidAmount"],
      [{ amount: 1_000_000_000 }, "amount", "invalidAmount"],
      [{ dueDate: "2026-02-30" }, "dueDate", "invalidDate"],
      [{ target: { kind: "students", studentIds: [] } }, "target", "required"],
      [{ target: { kind: "students", studentIds: many } }, "target", "tooManyStudents"],
    ];
    for (const [over, field, want] of bad) {
      const err = (await failure(create(forStudents([a.id], over)))) as ValidationError;
      expect(err.fieldErrors?.[field]?.code, `${field} ${want}`).toBe(want);
    }
  });
});

describe("students who join later", () => {
  const enrolInto = (studentId: string, groupId: string) =>
    enrollStudent(fx.db, owner, miami, studentId, { groupId }, NOW);

  it("enrolling in the group: charged while the due date hasn't passed, not after", async () => {
    const g = await group();
    const dueToday = await create(forGroup(g.id));
    const past = await create(forGroup(g.id, { dueDate: "2026-12-13" }));
    const optional = await create(forGroup(g.id, { optional: true }));
    const s = await makeStudent(fx, "miami");
    await pay(s.id, 1000);
    await enrolInto(s.id, g.id);
    const rows = await chargesOf(dueToday.id);
    expect(rows).toHaveLength(1);
    // Automatic, as monthly fees are; credit pays it at once.
    expect(rows[0]).toMatchObject({ studentId: s.id, amount: 5000, createdBy: null });
    expect((await ledgerOf(s.id)).charges[0]).toMatchObject({ paid: 1000 });
    expect(await chargesOf(past.id)).toEqual([]);
    expect(await chargesOf(optional.id)).toEqual([]);
  });

  it("leaving and coming back never charges twice", async () => {
    const g = await group();
    const r = await create(forGroup(g.id));
    const s = await makeStudent(fx, "miami");
    const e = await enrolInto(s.id, g.id);
    await endEnrollment(fx.db, owner, miami, e.id, {}, NOW);
    await enrolInto(s.id, g.id);
    expect(await chargesOf(r.id)).toHaveLength(1);
  });

  it("a student moved into the level is charged once, and only when moved", async () => {
    pinClock();
    const [level] = await fx.db.insert(levels).values({ centerId: fx.miamiId, name: "مستوى جديد" }).returning();
    const r = await create(forLevel(level.id));
    const s = await makeStudent(fx, "miami");
    const details = (levelId: string) => ({
      fullName: "منقول",
      levelId,
      parent: { mode: "link", parentId: s.parentId },
    });
    await updateStudent(fx.db, owner, miami, s.id, details(s.levelId));
    expect(await chargesOf(r.id)).toEqual([]);
    await updateStudent(fx.db, owner, miami, s.id, details(level.id));
    await updateStudent(fx.db, owner, miami, s.id, details(level.id));
    expect(await chargedIds(r.id)).toEqual([s.id]);
  });

  it("an inactive student moved into the level is not charged", async () => {
    pinClock();
    const [level] = await fx.db.insert(levels).values({ centerId: fx.miamiId, name: "مستوى تاني" }).returning();
    const r = await create(forLevel(level.id));
    const s = await makeStudent(fx, "miami");
    await deactivate(s.id);
    await updateStudent(fx.db, owner, miami, s.id, {
      fullName: "موقوف",
      levelId: level.id,
      parent: { mode: "link", parentId: s.parentId },
    });
    expect(await chargesOf(r.id)).toEqual([]);
  });

  it("a student registered into the level and its groups gets each once", async () => {
    pinClock();
    const g1 = await group();
    const g2 = await group("miami", g1.levelId);
    const wanted = [
      await create(forLevel(g1.levelId)),
      await create(forGroup(g1.id)),
      await create(forGroup(g2.id)),
    ];
    const other = await create(forGroup((await group()).id));
    const [blank] = (await makeBatch(fx, "miami", 1)).codes;
    const { id } = await registerStudent(fx.db, owner, miami, {
      code: blank,
      fullName: "طالب جديد",
      levelId: g1.levelId,
      parent: { mode: "new", name: "ولي أمر", phone: "01144445555" },
      groups: [{ groupId: g1.id }, { groupId: g2.id }],
    });
    for (const r of wanted) expect(await chargedIds(r.id)).toEqual([id]);
    expect(await chargesOf(other.id)).toEqual([]);
  });
});

describe("a join and a new requirement at the same moment (ruling 19)", () => {
  // PGlite has one connection, so two transactions can't interleave here. What keeps them apart
  // is checked instead: the statements that lock or write, in order. Both sides take the branch's
  // row first (shared for a join, exclusive for a requirement), and only then the students.
  const statements: string[] = [];
  const spied = () => {
    statements.length = 0;
    const { $client } = fx.db as unknown as { $client: PGlite };
    const logger = { logQuery: (q: string) => void statements.push(q.toLowerCase().replace(/\s+/g, " ")) };
    return drizzle($client, { schema, logger }) as unknown as Db;
  };
  const order = () =>
    statements.flatMap((q) => {
      if (q.includes('from "centers"') && q.includes("for share")) return ["branch shared"];
      if (q.includes('from "centers"') && q.includes("for no key update")) return ["branch exclusive"];
      if (q.includes('"students"') && q.includes("for update")) return ["lock students"];
      if (/^insert into "enrollments"/.test(q)) return ["enrolment"];
      if (/^update "students"/.test(q)) return ["student"];
      if (/^ ?insert into "charges"/.test(q) && q.includes('"payment_requirements"')) return ["charge"];
      return [];
    });

  it("joins: the branch, the student, what joins them, then the charges", async () => {
    pinClock();
    const g = await group();
    const s = await makeStudent(fx, "miami");
    await enrollStudent(spied(), owner, miami, s.id, { groupId: g.id }, NOW);
    expect(order().slice(0, 3)).toEqual(["branch shared", "lock students", "enrolment"]);
    expect(order().at(-1)).toBe("charge");

    await updateStudent(spied(), owner, miami, s.id, {
      fullName: "اسم",
      levelId: g.levelId,
      parent: { mode: "link", parentId: s.parentId },
    });
    expect(order()).toEqual(["branch shared", "lock students", "student", "charge"]);

    const [blank] = (await makeBatch(fx, "miami", 1)).codes;
    await registerStudent(spied(), owner, miami, {
      code: blank,
      fullName: "طالب جديد",
      levelId: g.levelId,
      parent: { mode: "new", name: "ولي أمر", phone: "01144446666" },
      groups: [{ groupId: g.id }],
    });
    expect(order()[0]).toBe("branch shared");
    expect(order().at(-1)).toBe("charge");
  });

  it("requirements: the branch exclusively, then all the students in id order, then the charges", async () => {
    const g = await group();
    const g2 = await group();
    await member(g.id);
    await member(g2.id);
    const { id } = await createRequirement(spied(), editor, miami, forGroup(g.id), NOW);
    expect(order()).toEqual(["branch exclusive", "lock students", "charge"]);
    expect(statements.find((q) => q.includes("for update"))).toMatch(/order by "students"\."id" asc for update/);
    const form = await opened(id);
    await updateRequirement(spied(), editor, miami, id, forGroup(g2.id, { amount: 6000 }), form, NOW);
    expect(order()).toEqual(["branch exclusive", "lock students", "charge"]);
    await deleteRequirement(spied(), editor, miami, id);
    expect(order()).toEqual(["branch exclusive", "lock students"]);
  });

  it("a tick takes the branch before the student too", async () => {
    const g = await group();
    const s = await member(g.id);
    const { id } = await create(forGroup(g.id, { optional: true }));
    await optIn(spied(), editor, miami, id, s.id, NOW);
    expect(order()).toEqual(["branch shared", "lock students", "charge"]);
    await optOut(spied(), editor, miami, id, s.id);
    expect(order()).toEqual(["branch shared", "lock students"]);
  });

  it("many students cost as many statements as one", async () => {
    const g = await group();
    for (let i = 0; i < 12; i++) await member(g.id);
    await createRequirement(spied(), editor, miami, forGroup(g.id), NOW);
    const many = statements.length;
    const g1 = await group();
    await member(g1.id);
    await createRequirement(spied(), editor, miami, forGroup(g1.id), NOW);
    expect(statements.length).toBe(many);
  });
});

describe("optional: ticking and unticking", () => {
  const optional = async () => {
    const g = await group();
    const s = await member(g.id);
    const { id } = await create(forGroup(g.id, { optional: true, dueDate: "2026-12-20" }));
    return { id, s, g };
  };
  const tick = (id: string, studentId: string) => optIn(fx.db, collector, miami, id, studentId, NOW);
  const untick = (id: string, studentId: string) => optOut(fx.db, editor, miami, id, studentId);

  it("ticks with payments.add, pays from credit, is logged on the student, and twice is once", async () => {
    const { id, s } = await optional();
    await pay(s.id, 2000);
    await tick(id, s.id);
    await tick(id, s.id);
    const rows = await chargesOf(id);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ studentId: s.id, amount: 5000, dueDate: "2026-12-20", createdBy: collector.userId });
    expect(await ledgerOf(s.id)).toMatchObject({ credit: 0 });
    const entries = await logs("requirement.optIn", s.id);
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ entity: "student", userId: collector.userId });
    expect(entries[0].details).toMatchObject({ code: s.code, requirementId: id, title: "كتاب المراجعة", amount: 5000 });
  });

  it("only an optional one, and only a student it is for", async () => {
    const { id, g } = await optional();
    expect(await code(tick(id, (await makeStudent(fx, "miami")).id))).toBe("notInTarget");
    const left = await makeStudent(fx, "miami");
    await enrol(left.id, g.id, "2026-09-01", TODAY);
    expect(await code(tick(id, left.id))).toBe("notInTarget");
    const s = await makeStudent(fx, "miami");
    const required = await create(forStudents([s.id]));
    expect(await code(tick(required.id, s.id))).toBe("notOptional");
    expect(await code(untick(required.id, s.id))).toBe("notOptional");
  });

  it("a deleted or hidden student, another branch's and an unknown requirement are not found", async () => {
    const { id, s, g } = await optional();
    const deleted = await member(g.id);
    await remove(deleted.id);
    const hidden = await member(g.id);
    await hide(hidden.id);
    const other = await makeStudent(fx, "seouf");
    for (const student of [deleted.id, hidden.id, other.id, "nope"]) {
      expect(await failure(tick(id, student))).toBeInstanceOf(NotFoundError);
    }
    expect(await failure(untick(id, hidden.id))).toBeInstanceOf(NotFoundError);
    for (const r of ["nope", crypto.randomUUID()]) expect(await failure(tick(r, s.id))).toBeInstanceOf(NotFoundError);
    expect(await failure(optIn(fx.db, owner, seouf, id, s.id, NOW))).toBeInstanceOf(NotFoundError);
    expect(await failure(optOut(fx.db, owner, seouf, id, s.id))).toBeInstanceOf(NotFoundError);
  });

  it("unticking deletes an unpaid charge and is logged; again changes nothing", async () => {
    const { id, s } = await optional();
    await tick(id, s.id);
    // It can go even after they left the group.
    await fx.db.update(enrollments).set({ endDate: TODAY }).where(eq(enrollments.studentId, s.id));
    await untick(id, s.id);
    await untick(id, s.id);
    expect(await chargesOf(id)).toEqual([]);
    const entries = await logs("requirement.optOut", s.id);
    expect(entries).toHaveLength(1);
    expect(entries[0].details).toMatchObject({ code: s.code, requirementId: id, title: "كتاب المراجعة", amount: 5000 });
  });

  it("unticking is refused once money was paid, even when that receipt was cancelled", async () => {
    const { id, s } = await optional();
    await tick(id, s.id);
    const [charge] = await chargesOf(id);
    const { paymentId } = await pay(s.id, 1000, [charge.id]);
    expect(await code(untick(id, s.id))).toBe("hasPayments");
    await voidPayment(fx.db, owner, miami, paymentId, "غلطة", NOW);
    // The cancelled receipt still lists what it had paid: its allocation row must stay.
    expect(await code(untick(id, s.id))).toBe("hasPayments");
    expect(await fx.db.$count(paymentAllocations, eq(paymentAllocations.chargeId, charge.id))).toBe(1);
  });

  it("unticking never erases a forgiveness, and ticking again doesn't either", async () => {
    const { id, s } = await optional();
    await tick(id, s.id);
    const [charge] = await chargesOf(id);
    await waiveCharge(fx.db, owner, miami, charge.id, "ظروف", NOW);
    expect(await code(untick(id, s.id))).toBe("alreadyWaived");
    await tick(id, s.id);
    expect(await chargesOf(id)).toMatchObject([{ id: charge.id, waiveReason: "ظروف" }]);
  });

  it("the collect screen offers it until it is ticked", async () => {
    const { id, s } = await optional();
    const byLevel = await create(forLevel(s.levelId, { optional: true, title: "رحلة", dueDate: "2026-12-16" }));
    await create(forLevel(s.levelId, { title: "مطلوبة" }));
    await create(forGroup((await group()).id, { optional: true }));
    const ctx = () => collectContext(fx.db, collector, miami, s.id, NOW);
    expect((await ctx()).offers).toEqual([
      { requirementId: byLevel.id, title: "رحلة", amount: 5000, dueDate: "2026-12-16" },
      { requirementId: id, title: "كتاب المراجعة", amount: 5000, dueDate: "2026-12-20" },
    ]);
    await tick(id, s.id);
    const after = await ctx();
    expect(after.offers.map((o) => o.requirementId)).toEqual([byLevel.id]);
    expect(after.ledger.charges.some((c) => c.label.title === "كتاب المراجعة" && c.remaining === 5000)).toBe(true);
  });
});

describe("updateRequirement", () => {
  const update = async (id: string, i: RequirementInput, form?: RequirementOpened) =>
    updateRequirement(fx.db, editor, miami, id, i, form ?? (await opened(id)), NOW);

  it("a new amount changes unpaid charges only; a raise spends credit; title and due date change for all", async () => {
    const unpaid = await makeStudent(fx, "miami");
    const part = await makeStudent(fx, "miami");
    const forgiven = await makeStudent(fx, "miami");
    const credit = await makeStudent(fx, "miami");
    const kids = [unpaid, part, forgiven, credit].map((s) => s.id);
    const { id } = await create(forStudents(kids));
    const of = async (s: { id: string }) => (await chargesOf(id)).find((c) => c.studentId === s.id)!;
    await pay(part.id, 1000);
    await waiveCharge(fx.db, owner, miami, (await of(forgiven)).id, "ظروف", NOW);
    await pay(credit.id, 700, []); // kept as credit on purpose

    await update(id, forStudents(kids, { title: "كتاب تاني", amount: 7000, dueDate: "2026-12-25" }));
    expect(await of(unpaid)).toMatchObject({ amount: 7000, dueDate: "2026-12-25" });
    expect(await of(part)).toMatchObject({ amount: 5000, dueDate: "2026-12-25" });
    expect(await of(forgiven)).toMatchObject({ amount: 5000 });
    const ledger = await ledgerOf(credit.id);
    expect(ledger).toMatchObject({ credit: 0 });
    expect(ledger.charges[0]).toMatchObject({ amount: 7000, paid: 700, label: { title: "كتاب تاني" } });
    const [log] = await logs("requirement.update", id);
    expect(log.details).toMatchObject({ title: "كتاب تاني", from: 5000, to: 7000, repriced: 2, charged: 0 });
  });

  it("a lower amount leaves credit kept on purpose alone", async () => {
    const s = await makeStudent(fx, "miami");
    const { id } = await create(forStudents([s.id]));
    await pay(s.id, 700, []);
    await update(id, forStudents([s.id], { amount: 4000 }));
    expect(await ledgerOf(s.id)).toMatchObject({ credit: 700, charges: [{ amount: 4000, paid: 0 }] });
  });

  it("a receipt that was cancelled leaves its fee unpaid, so the new amount applies", async () => {
    const s = await makeStudent(fx, "miami");
    const { id } = await create(forStudents([s.id]));
    const { paymentId } = await pay(s.id, 5000);
    await voidPayment(fx.db, owner, miami, paymentId, "غلطة", NOW);
    await update(id, forStudents([s.id], { amount: 4000 }));
    expect((await chargesOf(id))[0].amount).toBe(4000);
  });

  it("an amount changed for one student survives every new amount, even one equal to it (ruling 20)", async () => {
    const s = await makeStudent(fx, "miami");
    const other = await makeStudent(fx, "miami");
    const { id } = await create(forStudents([s.id, other.id]));
    const amounts = async () => {
      const rows = await chargesOf(id);
      return [s, other].map((k) => rows.find((c) => c.studentId === k.id)!.amount);
    };
    const own = (await chargesOf(id)).find((c) => c.studentId === s.id)!;
    await adjustCharge(fx.db, owner, miami, own.id, 2500, "خصم");
    await update(id, forStudents([], { amount: 6000 }));
    expect(await amounts()).toEqual([2500, 6000]);
    await update(id, forStudents([], { amount: 2500 }));
    expect(await amounts()).toEqual([2500, 2500]);
    await update(id, forStudents([], { amount: 7000, dueDate: "2026-12-25" }));
    expect(await amounts()).toEqual([2500, 7000]);
    // The date isn't theirs alone: it follows.
    expect((await chargesOf(id)).map((c) => c.dueDate)).toEqual(["2026-12-25", "2026-12-25"]);
    const log = (await logs("requirement.update", id)).find((l) => (l.details as { to?: number }).to === 7000);
    expect(log?.details).toMatchObject({ repriced: 1 });
  });

  it("set back to the requirement's own amount, it follows the next new one again (ruling 22)", async () => {
    const s = await makeStudent(fx, "miami");
    const { id } = await create(forStudents([s.id]));
    const now = async () => (await chargesOf(id))[0];
    const own = await now();
    await adjustCharge(fx.db, owner, miami, own.id, 2500, "خصم");
    expect((await now()).adjusted).toBe(true);
    await adjustCharge(fx.db, owner, miami, own.id, 5000, "رجع للسعر");
    expect(await now()).toMatchObject({ amount: 5000, adjusted: false });
    await update(id, forStudents([], { amount: 6000 }));
    expect((await now()).amount).toBe(6000);

    // The requirement came to the student's own amount: saying that amount again clears the mark too.
    await adjustCharge(fx.db, owner, miami, own.id, 2500, "خصم");
    await update(id, forStudents([], { amount: 2500 }));
    expect((await now()).adjusted).toBe(true);
    await adjustCharge(fx.db, owner, miami, own.id, 2500, "رجع للسعر");
    expect((await now()).adjusted).toBe(false);
    await update(id, forStudents([], { amount: 7000 }));
    expect((await now()).amount).toBe(7000);
  });

  it("a charge paid during a price change follows the next one once its receipt is cancelled", async () => {
    const s = await makeStudent(fx, "miami");
    const { id } = await create(forStudents([s.id]));
    const { paymentId } = await pay(s.id, 5000);
    await update(id, forStudents([], { amount: 7000 }));
    expect((await chargesOf(id))[0].amount).toBe(5000);
    await voidPayment(fx.db, owner, miami, paymentId, "غلطة", NOW);
    await update(id, forStudents([], { amount: 8000 }));
    expect((await chargesOf(id))[0].amount).toBe(8000);
  });

  it("a form opened before another edit is refused, and puts nothing old back", async () => {
    const g = await group();
    const g2 = await group("miami", g.levelId);
    const s = await member(g.id);
    const { id } = await create(forGroup(g.id));
    const form = await opened(id);
    const changes: Partial<RequirementInput>[] = [
      { title: "اسم تاني" },
      { amount: 7000 },
      { dueDate: "2026-12-25" },
      { target: { kind: "group", groupId: g2.id } },
    ];
    for (const change of changes) {
      await update(id, forGroup(g.id)); // as the form was opened
      await update(id, forGroup(g.id, change));
      const saved = await opened(id);
      const [before] = await chargesOf(id);
      expect(await code(update(id, forGroup(g.id, { title: "تصحيح" }), form)), Object.keys(change)[0]).toBe(
        "requirementChanged",
      );
      expect(await opened(id)).toEqual(saved);
      expect((await chargesOf(id)).find((c) => c.studentId === s.id)).toEqual(before);
    }
  });

  it("the same edit sent again by an old form changes nothing and isn't refused", async () => {
    const s = await makeStudent(fx, "miami");
    const { id } = await create(forStudents([s.id]));
    const form = await opened(id);
    const edit = forStudents([], { amount: 7000 });
    await update(id, edit, form);
    await update(id, edit, form);
    expect(await logs("requirement.update", id)).toHaveLength(1);
  });

  it("refuses an edit that doesn't say what its form was opened with", async () => {
    const s = await makeStudent(fx, "miami");
    const { id } = await create(forStudents([s.id]));
    expect(await code(update(id, forStudents([], { amount: 7000 }), {} as RequirementOpened))).toBe("invalid");
    expect((await chargesOf(id))[0].amount).toBe(5000);
  });

  it("chosen students: new ones are charged, and leaving one out removes nobody", async () => {
    const a = await makeStudent(fx, "miami");
    const b = await makeStudent(fx, "miami");
    const { id } = await create(forStudents([a.id]));
    await update(id, forStudents([b.id]));
    expect(await chargedIds(id)).toEqual(ids(a, b));
    expect(await fx.db.$count(paymentRequirementStudents, eq(paymentRequirementStudents.requirementId, id))).toBe(2);
    await update(id, forStudents([]));
    expect(await chargedIds(id)).toEqual(ids(a, b));
    const other = await makeStudent(fx, "seouf");
    expect(await failure(update(id, forStudents([other.id])))).toBeInstanceOf(NotFoundError);
  });

  it("a student already chosen can be deactivated later: editing still works", async () => {
    const a = await makeStudent(fx, "miami");
    const { id } = await create(forStudents([a.id]));
    await deactivate(a.id);
    await update(id, forStudents([a.id], { title: "اسم تاني" }));
    expect((await getRequirement(fx.db, viewer, miami, id, NOW)).requirement.title).toBe("اسم تاني");
  });

  it("another group: its students are charged too, and the old ones keep theirs", async () => {
    const g = await group();
    const g2 = await group();
    const a = await member(g.id);
    const b = await member(g2.id);
    const { id } = await create(forGroup(g.id));
    await update(id, forGroup(g2.id));
    expect(await chargedIds(id)).toEqual(ids(a, b));
    expect(await failure(update(id, forGroup((await group("seouf")).id)))).toBeInstanceOf(NotFoundError);
  });

  it("the same target charges nobody new: a joiner after the due date stays uncharged", async () => {
    const g = await group();
    const { id } = await create(forGroup(g.id, { dueDate: "2026-12-01" }));
    await member(g.id);
    await update(id, forGroup(g.id, { title: "اسم تاني", dueDate: "2026-12-01" }));
    expect(await chargesOf(id)).toEqual([]);
  });

  it("widening an optional one charges nobody", async () => {
    const g2 = await group();
    await member(g2.id);
    const { id } = await create(forGroup((await group()).id, { optional: true }));
    await update(id, forGroup(g2.id, { optional: true }));
    expect(await chargesOf(id)).toEqual([]);
  });

  it("the kind of target, and whether it is optional, can't change; the same again logs nothing", async () => {
    const g = await group();
    const { id } = await create(forGroup(g.id));
    expect(await code(update(id, forLevel(g.levelId)))).toBe("targetKind");
    expect(await code(update(id, forGroup(g.id, { optional: true })))).toBe("optionalFixed");
    await update(id, forGroup(g.id));
    expect(await logs("requirement.update", id)).toEqual([]);
    expect(await failure(update(crypto.randomUUID(), forGroup(g.id)))).toBeInstanceOf(NotFoundError);
  });
});

describe("deleteRequirement", () => {
  const drop = (id: string) => deleteRequirement(fx.db, editor, miami, id);

  it("deletes it with its unpaid charges, and logs how many", async () => {
    const a = await makeStudent(fx, "miami");
    const b = await makeStudent(fx, "miami");
    const { id } = await create(forStudents([a.id, b.id]));
    await waiveCharge(fx.db, owner, miami, (await chargesOf(id))[0].id, "ظروف", NOW);
    await drop(id);
    expect(await chargesOf(id)).toEqual([]);
    expect(await fx.db.$count(paymentRequirements, eq(paymentRequirements.id, id))).toBe(0);
    expect((await logs("requirement.delete", id))[0].details).toMatchObject({
      title: "كتاب المراجعة",
      amount: 5000,
      charges: 2,
      forgiven: 1,
    });
    expect(await failure(drop(id))).toBeInstanceOf(NotFoundError);
  });

  it("refuses with a payment, cancelled or not, a hidden student's included", async () => {
    const a = await makeStudent(fx, "miami");
    const { id } = await create(forStudents([a.id]));
    const { paymentId } = await pay(a.id, 1000);
    expect(await code(drop(id))).toBe("hasPayments");
    await voidPayment(fx.db, owner, miami, paymentId, "غلطة", NOW);
    expect(await code(drop(id))).toBe("hasPayments");
    await hide(a.id);
    expect(await code(drop(id))).toBe("hasPayments");
    expect(await chargesOf(id)).toHaveLength(1);
  });
});

describe("reading", () => {
  it("the list and the page: newest first, names, counts and states; cancelled money doesn't count", async () => {
    const f = await createFixture();
    try {
      const boss = await makeActor(f, { role: "owner", username: "owner2" });
      const here = await testScope(f, f.miamiId);
      const g = await makeGroup(f, "miami", { monthlyFee: 0 });
      const kids: { id: string }[] = [];
      for (let i = 0; i < 4; i++) {
        const s = await makeStudent(f, "miami", { name: `طالب ${i}`, levelId: g.levelId });
        await f.db
          .insert(enrollments)
          .values({ centerId: f.miamiId, studentId: s.id, groupId: g.id, startDate: "2026-09-01" });
        kids.push(s);
      }
      const made = [
        await createRequirement(f.db, boss, here, forGroup(g.id), NOW),
        await createRequirement(f.db, boss, here, forStudents([kids[0].id], { optional: true }), NOW),
        await createRequirement(f.db, boss, here, forLevel(g.levelId, { optional: true }), NOW),
      ];
      const [first, second, third] = made;
      for (const [i, r] of made.entries()) {
        await f.db
          .update(paymentRequirements)
          .set({ createdAt: new Date(NOW.getTime() + i * 1000) })
          .where(eq(paymentRequirements.id, r.id));
      }
      const take = (i: number, amount: number) => collectPayment(f.db, boss, here, { studentId: kids[i].id, amount }, NOW);
      await take(0, 5000);
      await take(1, 2000);
      const { paymentId } = await take(2, 5000);
      await voidPayment(f.db, boss, here, paymentId, "غلطة", NOW);
      const rows = await f.db.select().from(charges).where(eq(charges.requirementId, first.id));
      await waiveCharge(f.db, boss, here, rows.find((c) => c.studentId === kids[3].id)!.id, "ظروف", NOW);

      const list = await listRequirements(f.db, boss, await testScope(f, "all"));
      expect(list.map((r) => r.id)).toEqual([third.id, second.id, first.id]);
      expect(list[2]).toMatchObject({
        title: "كتاب المراجعة",
        amount: 5000,
        optional: false,
        target: "group",
        dueDate: TODAY,
        counts: { charged: 4, paid: 1, collected: 7000 },
      });
      expect(list[2].targetLabel).toContain("مدرس");
      expect(list[2].branchName).toBeTruthy();
      expect(list[1]).toMatchObject({ target: "students", targetLabel: "1", counts: { charged: 0, paid: 0, collected: 0 } });
      const [level] = await f.db.select().from(levels).where(eq(levels.id, g.levelId));
      expect(list[0].targetLabel).toBe(level.name);
      expect(await listRequirements(f.db, boss, await testScope(f, f.seoufId))).toEqual([]);

      const { requirement, students: shown } = await getRequirement(f.db, boss, here, first.id, NOW);
      expect(requirement).toMatchObject({ id: first.id, groupId: g.id, levelId: null });
      expect(shown.map((s) => [s.name, s.state, s.paid])).toEqual([
        ["طالب 0", "paid", 5000],
        ["طالب 1", "partial", 2000],
        ["طالب 2", "open", 0],
        ["طالب 3", "waived", 0],
      ]);
      await optIn(f.db, boss, here, third.id, kids[1].id, NOW);
      const ticks = await getRequirement(f.db, boss, here, third.id, NOW);
      expect(ticks.students.map((s) => s.state)).toEqual(["notTicked", "open", "notTicked", "notTicked"]);
    } finally {
      await closeTestDb(f.db);
    }
  });

  it("a student hidden by a clean-up isn't listed or counted; another branch's requirement is not found", async () => {
    const a = await makeStudent(fx, "miami");
    const b = await makeStudent(fx, "miami");
    const { id } = await create(forStudents([a.id, b.id]));
    await hide(a.id);
    const r = await getRequirement(fx.db, viewer, miami, id, NOW);
    expect(r.students.map((s) => s.studentId)).toEqual([b.id]);
    expect(r.requirement.counts.charged).toBe(1);
    expect(await failure(getRequirement(fx.db, owner, seouf, id, NOW))).toBeInstanceOf(NotFoundError);
    expect(await failure(getRequirement(fx.db, owner, miami, "nope", NOW))).toBeInstanceOf(NotFoundError);
    expect((await getRequirement(fx.db, owner, all, id, NOW)).requirement.id).toBe(id);
  });

  it("the form's groups and levels are the branch's, for payments.edit; a stopped group still names its requirement", async () => {
    const g = await group();
    const other = await group("seouf");
    const { id } = await create(forGroup(g.id));
    await fx.db.update(groups).set({ active: false }).where(eq(groups.id, g.id));
    const o = await requirementOptions(fx.db, editor, miami);
    expect(o.groups.find((x) => x.id === g.id)).toMatchObject({ active: false });
    expect(o.levels.some((x) => x.id === g.levelId)).toBe(true);
    expect(o.groups.some((x) => x.id === other.id)).toBe(false);
    expect(await failure(requirementOptions(fx.db, collector, miami))).toBeInstanceOf(ForbiddenError);
    expect((await getRequirement(fx.db, viewer, miami, id, NOW)).requirement.targetLabel).toContain("مدرس");
  });
});

describe("permissions and scope", () => {
  it("who may do what (spec §6)", async () => {
    const g = await group();
    const s = await member(g.id);
    const { id } = await create(forGroup(g.id, { optional: true }));
    const nobody = await staff("rnone", ["students.view", "students.edit"]);
    const allowed = async (p: Promise<unknown>) => {
      try {
        await p;
        return true;
      } catch (err) {
        if (err instanceof ForbiddenError) return false;
        throw err;
      }
    };
    const run = async (a: Actor) => ({
      list: await allowed(listRequirements(fx.db, a, miami)),
      get: await allowed(getRequirement(fx.db, a, miami, id, NOW)),
      optIn: await allowed(optIn(fx.db, a, miami, id, s.id, NOW)),
      optOut: await allowed(optOut(fx.db, a, miami, id, s.id)),
      create: await allowed(create(forGroup(g.id, { optional: true }), a)),
      update: await allowed(updateRequirement(fx.db, a, miami, id, forGroup(g.id, { optional: true }), await opened(id), NOW)),
    });
    const none = { list: false, get: false, optIn: false, optOut: false, create: false, update: false };
    expect(await run(nobody)).toEqual(none);
    expect(await run(viewer)).toEqual({ ...none, list: true, get: true });
    expect(await run(collector)).toEqual({ ...none, list: true, get: true, optIn: true });
    expect(await run(editor)).toEqual({ list: true, get: true, optIn: true, optOut: true, create: true, update: true });
    expect(await failure(deleteRequirement(fx.db, collector, miami, id))).toBeInstanceOf(ForbiddenError);
  });

  it("all branches: every write asks for a branch", async () => {
    const g = await group();
    const s = await member(g.id);
    const i = forGroup(g.id, { optional: true });
    const { id } = await create(i);
    const form = await opened(id);
    for (const write of [
      () => createRequirement(fx.db, owner, all, i, NOW),
      () => updateRequirement(fx.db, owner, all, id, i, form, NOW),
      () => deleteRequirement(fx.db, owner, all, id),
      () => optIn(fx.db, owner, all, id, s.id, NOW),
      () => optOut(fx.db, owner, all, id, s.id),
    ]) {
      expect(await code(write())).toBe("chooseBranch");
    }
  });

  it("another branch can't change or delete it", async () => {
    const { id } = await create(forGroup((await group()).id));
    const there = await group("seouf");
    const form = await opened(id);
    const change = updateRequirement(fx.db, owner, seouf, id, forGroup(there.id), form, NOW);
    expect(await failure(change)).toBeInstanceOf(NotFoundError);
    expect(await failure(deleteRequirement(fx.db, owner, seouf, id))).toBeInstanceOf(NotFoundError);
    expect(await fx.db.$count(paymentRequirements, eq(paymentRequirements.id, id))).toBe(1);
  });
});
