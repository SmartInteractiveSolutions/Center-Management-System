import { and, eq, inArray } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { activityLog, enrollments, levels, parents, studentCards, students, termCleanups } from "@/db/schema";
import { cairoDate } from "@/lib/cairo-today";
import { ForbiddenError, NotFoundError, ValidationError } from "@/lib/errors";
import type { Actor } from "@/server/actor";
import type { CenterScope } from "@/server/scope";
import { registerInputFromForm, registerStudent } from "@/server/students/students";
import {
  createFixture,
  makeActor,
  makeBatch,
  makeGroup,
  makeParent,
  makeStudent,
  type Fixture,
} from "../../helpers/fixtures";
import { testScope } from "../../helpers/scope";

let fx: Fixture;
let owner: Actor;
let adder: Actor;
let viewer: Actor;
let miami: CenterScope;
let seouf: CenterScope;
let all: CenterScope;
/** M-000001..M-000030, the branch's first cards (made before anything else). */
let cards: string[];
let levelId: string;
let groupA: string;
let groupB: string;

beforeAll(async () => {
  fx = await createFixture();
  cards = (await makeBatch(fx, "miami", 30)).codes;
  owner = await makeActor(fx, { role: "owner", username: "owner1" });
  adder = await makeActor(fx, { role: "staff", center: "miami", username: "madder", permissions: ["students.add"] });
  viewer = await makeActor(fx, { role: "staff", center: "miami", username: "mviewer", permissions: ["students.view"] });
  miami = await testScope(fx, fx.miamiId);
  seouf = await testScope(fx, fx.seoufId);
  all = await testScope(fx, "all");
  const [level] = await fx.db.insert(levels).values({ centerId: fx.miamiId, name: "تالتة ثانوي" }).returning();
  levelId = level.id;
  groupA = (await makeGroup(fx, "miami", { levelId })).id;
  groupB = (await makeGroup(fx, "miami", { levelId })).id;
});

async function failure(p: Promise<unknown>) {
  const err = await p.then(() => null, (e: unknown) => e);
  expect(err).not.toBeNull();
  return err;
}

let phoneSeq = 0;
/** A fresh Egyptian mobile no other test uses. */
const freshPhone = () => `0112${String(++phoneSeq).padStart(7, "0")}`;

const input = (over: Record<string, unknown> = {}) => ({
  code: cards[29],
  fullName: "أحمد محمد",
  levelId,
  parent: { mode: "new", name: "محمد علي", phone: freshPhone() },
  groups: [],
  ...over,
});

async function cardOf(code: string) {
  const [card] = await fx.db.select().from(studentCards).where(eq(studentCards.code, code));
  return card;
}

async function studentCount() {
  return (await fx.db.select({ id: students.id }).from(students)).length;
}

describe("registerStudent", () => {
  it("registers M-000001 from a blank card: student, parent, card active, two enrolments, activity rows", async () => {
    expect(cards[0]).toBe("M-000001");
    const before = new Date();
    const result = await registerStudent(fx.db, owner, miami, {
      code: " m000001 ",
      fullName: "  سارة أحمد ",
      levelId,
      parent: { mode: "new", name: "أحمد سعيد", phone: "010-1234-0001", phone2: "٠١٢٢٣٣٣٤٤٤٥" },
      groups: [{ groupId: groupA }, { groupId: groupB, monthlyFeeOverride: 15050 }],
      gender: "female",
      phone: "01055550001",
      school: "مدرسة النصر",
    });
    expect(result.code).toBe("M-000001");

    const [student] = await fx.db.select().from(students).where(eq(students.id, result.id));
    expect(student).toMatchObject({
      centerId: fx.miamiId,
      code: "M-000001",
      fullName: "سارة أحمد",
      levelId,
      gender: "female",
      phone: "01055550001",
      school: "مدرسة النصر",
      address: null,
      notes: null,
      status: "active",
      deletedAt: null,
      createdBy: owner.userId,
    });

    const [parent] = await fx.db.select().from(parents).where(eq(parents.id, student.parentId));
    expect(parent).toMatchObject({ centerId: fx.miamiId, name: "أحمد سعيد", phone: "01012340001", phone2: "01223334445" });

    const card = await cardOf("M-000001");
    expect(card.status).toBe("active");
    expect(card.studentId).toBe(result.id);
    expect(card.assignedAt!.getTime()).toBeGreaterThanOrEqual(before.getTime() - 1000);

    const rows = await fx.db
      .select()
      .from(enrollments)
      .where(eq(enrollments.studentId, result.id))
      .orderBy(enrollments.monthlyFeeOverride);
    expect(rows).toHaveLength(2);
    const today = cairoDate(new Date());
    expect(rows.map((r) => [r.groupId, r.startDate, r.endDate, r.monthlyFeeOverride, r.centerId, r.createdBy]).sort()).toEqual(
      [
        [groupA, today, null, null, fx.miamiId, owner.userId],
        [groupB, today, null, 15050, fx.miamiId, owner.userId],
      ].sort(),
    );

    const log = await fx.db
      .select({ action: activityLog.action, entityId: activityLog.entityId, centerId: activityLog.centerId })
      .from(activityLog)
      .where(inArray(activityLog.entityId, [result.id, parent.id]));
    expect(log.map((l) => l.action).sort()).toEqual(["parent.create", "student.register"]);
    expect(log.every((l) => l.centerId === fx.miamiId)).toBe(true);
  });

  it("two concurrent registrations of one blank card: exactly one succeeds, the other throws cardInUse", async () => {
    const code = cards[1];
    const results = await Promise.allSettled([
      registerStudent(fx.db, owner, miami, input({ code, fullName: "الأول" })),
      registerStudent(fx.db, adder, miami, input({ code, fullName: "التاني" })),
    ]);
    const ok = results.filter((r) => r.status === "fulfilled");
    const failed = results.filter((r): r is PromiseRejectedResult => r.status === "rejected");
    expect(ok).toHaveLength(1);
    expect(failed).toHaveLength(1);
    expect(failed[0].reason).toBeInstanceOf(ValidationError);
    expect((failed[0].reason as ValidationError).payload.code).toBe("cardInUse");
    expect(await fx.db.select().from(students).where(eq(students.code, code))).toHaveLength(1);
  });

  it("refuses an active card (cardInUse), a lost card (cardRetired), M-999999 (cardNotIssued), S-000001 in Miami (cardOtherBranch)", async () => {
    const active = await makeStudent(fx, "miami");
    const lost = cards[2];
    const holder = await makeStudent(fx, "miami");
    await fx.db
      .update(studentCards)
      .set({ status: "retired", retiredReason: "lost", retiredAt: new Date(), studentId: holder.id, assignedAt: new Date() })
      .where(eq(studentCards.code, lost));
    await makeBatch(fx, "seouf", 1);
    const before = await studentCount();

    const cases: [string, string][] = [
      [active.code, "cardInUse"],
      [lost, "cardRetired"],
      ["M-999999", "cardNotIssued"],
      ["S-000001", "cardOtherBranch"],
      ["not a code", "invalid"],
    ];
    for (const [code, expected] of cases) {
      const err = await failure(registerStudent(fx.db, owner, miami, input({ code })));
      expect(err, code).toBeInstanceOf(ValidationError);
      expect((err as ValidationError).payload.code, code).toBe(expected);
      expect((err as ValidationError).fieldErrors?.code?.code, code).toBe(expected);
      // Nothing about another branch's card is told.
      expect((err as ValidationError).payload.params, code).toBeUndefined();
    }
    expect(await studentCount()).toBe(before);
  });

  it('refuses with scope "all" (ForbiddenError from requireWriteCenter) and writes nothing', async () => {
    const before = await studentCount();
    const parentsBefore = (await fx.db.select().from(parents)).length;
    const err = await failure(registerStudent(fx.db, owner, all, input({ code: cards[3] })));
    expect(err).toBeInstanceOf(ForbiddenError);
    expect((err as ForbiddenError).payload.code).toBe("chooseBranch");
    expect(await studentCount()).toBe(before);
    expect((await fx.db.select().from(parents)).length).toBe(parentsBefore);
    expect((await cardOf(cards[3])).status).toBe("blank");
  });

  it("new parent '+20 10 1234 5678' when 01012345678 exists in Miami → parentPhoneTaken with that parentId; the same phone in Seouf is a new parent", async () => {
    const existing = await makeParent(fx, "miami", { name: "ولي أمر قديم", phone: "01012345678" });
    const err = await failure(
      registerStudent(
        fx.db,
        owner,
        miami,
        input({ code: cards[4], parent: { mode: "new", name: "حد تاني", phone: "+20 10 1234 5678" } }),
      ),
    );
    expect(err).toBeInstanceOf(ValidationError);
    const v = err as ValidationError;
    expect(v.payload).toEqual({ code: "parentPhoneTaken", params: { parentId: existing.id } });
    expect(v.fieldErrors?.parentPhone).toEqual({ code: "parentPhoneTaken", params: { parentId: existing.id } });
    expect((await cardOf(cards[4])).status).toBe("blank");

    // Linking that parent works.
    const linked = await registerStudent(
      fx.db,
      owner,
      miami,
      input({ code: cards[4], parent: { mode: "link", parentId: existing.id } }),
    );
    const [row] = await fx.db.select({ parentId: students.parentId }).from(students).where(eq(students.id, linked.id));
    expect(row.parentId).toBe(existing.id);

    // Seouf has its own families: the same phone is a new parent there.
    const seoufLevel = (await fx.db.insert(levels).values({ centerId: fx.seoufId, name: "أولى" }).returning())[0];
    const seoufCard = (await makeBatch(fx, "seouf", 1)).codes[0];
    const s = await registerStudent(fx.db, owner, seouf, {
      code: seoufCard,
      fullName: "طالب سيوف",
      levelId: seoufLevel.id,
      parent: { mode: "new", name: "ولي أمر سيوف", phone: "+20 10 1234 5678" },
    });
    const [sp] = await fx.db
      .select({ centerId: parents.centerId, phone: parents.phone })
      .from(parents)
      .innerJoin(students, eq(students.parentId, parents.id))
      .where(eq(students.id, s.id));
    expect(sp).toEqual({ centerId: fx.seoufId, phone: "01012345678" });
  });

  it("level or group from Seouf in a Miami registration → NotFoundError, nothing written", async () => {
    const seoufGroup = await makeGroup(fx, "seouf");
    const inactive = await makeGroup(fx, "miami", { levelId, active: false });
    const otherParent = await makeParent(fx, "seouf", { name: "أب سيوف", phone: "01099990001" });
    const before = await studentCount();
    const parentsBefore = (await fx.db.select().from(parents)).length;
    const bad = [
      input({ code: cards[5], levelId: seoufGroup.levelId }),
      input({ code: cards[5], groups: [{ groupId: groupA }, { groupId: seoufGroup.id }] }),
      input({ code: cards[5], groups: [{ groupId: inactive.id }] }),
      input({ code: cards[5], parent: { mode: "link", parentId: otherParent.id } }),
    ];
    for (const b of bad) {
      expect(await failure(registerStudent(fx.db, owner, miami, b))).toBeInstanceOf(NotFoundError);
    }
    expect(await studentCount()).toBe(before);
    expect((await fx.db.select().from(parents)).length).toBe(parentsBefore);
    expect((await cardOf(cards[5])).status).toBe("blank");
  });

  it("linking a deleted or hidden parent → NotFoundError, nothing written", async () => {
    const deleted = await makeParent(fx, "miami", { name: "محذوف", phone: "01031320001" });
    await fx.db.update(parents).set({ deletedAt: new Date() }).where(eq(parents.id, deleted.id));
    const hidden = await makeParent(fx, "miami", { name: "مخفي", phone: "01031320002" });
    const [cleanup] = await fx.db
      .insert(termCleanups)
      .values({ centerId: fx.miamiId, purgeAfter: new Date(Date.now() + 864e5) })
      .returning();
    await fx.db.update(parents).set({ cleanupId: cleanup.id }).where(eq(parents.id, hidden.id));
    const before = await studentCount();
    for (const parentId of [deleted.id, hidden.id]) {
      const err = await failure(
        registerStudent(fx.db, owner, miami, input({ code: cards[9], parent: { mode: "link", parentId } })),
      );
      expect(err, parentId).toBeInstanceOf(NotFoundError);
    }
    expect(await studentCount()).toBe(before);
    expect((await cardOf(cards[9])).status).toBe("blank");
  });

  it("refuses bad fields with field errors before touching the card", async () => {
    const err = await failure(
      registerStudent(fx.db, owner, miami, {
        code: cards[6],
        fullName: " ",
        levelId,
        parent: { mode: "new", name: "", phone: "123" },
        groups: [{ groupId: groupA, monthlyFeeOverride: -1 }],
        phone: "12",
        gender: "other",
      }),
    );
    expect(err).toBeInstanceOf(ValidationError);
    const f = (err as ValidationError).fieldErrors!;
    expect(f.fullName?.code).toBe("required");
    expect(f.parentName?.code).toBe("required");
    expect(f.parentPhone?.code).toBe("phoneDigitsRange");
    expect(f.phone?.code).toBe("phoneDigitsRange");
    expect(f.groups?.code).toBe("invalidAmount");
    expect(f.gender?.code).toBe("invalid");
    expect((await cardOf(cards[6])).status).toBe("blank");
  });

  it("a staff member with students.add but not parents.add can create the parent inline", async () => {
    const r = await registerStudent(fx.db, adder, miami, input({ code: cards[7] }));
    const [row] = await fx.db.select({ parentId: students.parentId }).from(students).where(eq(students.id, r.id));
    const log = await fx.db
      .select({ action: activityLog.action, userId: activityLog.userId })
      .from(activityLog)
      .where(and(eq(activityLog.entityId, row.parentId), eq(activityLog.action, "parent.create")));
    expect(log).toEqual([{ action: "parent.create", userId: adder.userId }]);
  });

  it("without students.add → ForbiddenError", async () => {
    expect(await failure(registerStudent(fx.db, viewer, miami, input({ code: cards[8] })))).toBeInstanceOf(
      ForbiddenError,
    );
    expect((await cardOf(cards[8])).status).toBe("blank");
  });
});

describe("registerInputFromForm", () => {
  it("reads the form's fields into the service's input", () => {
    const form = new FormData();
    form.set("code", "M-000123");
    form.set("fullName", "سارة");
    form.set("levelId", "lvl");
    form.set("parentMode", "new");
    form.set("parentName", "أحمد");
    form.set("parentPhone", "01012345678");
    form.set("parentPhone2", "");
    form.append("groupId", "g1");
    form.append("groupId", "g2");
    form.set("fee:g2", "150.50");
    form.set("gender", "female");
    form.set("phone", "");
    form.set("school", "النصر");
    expect(registerInputFromForm(form)).toEqual({
      code: "M-000123",
      fullName: "سارة",
      levelId: "lvl",
      parent: { mode: "new", name: "أحمد", phone: "01012345678", phone2: "" },
      groups: [
        { groupId: "g1", monthlyFeeOverride: null },
        { groupId: "g2", monthlyFeeOverride: 15050 },
      ],
      gender: "female",
      phone: "",
      school: "النصر",
      address: undefined,
      notes: undefined,
    });
  });

  it("a link parent carries only its id; a bad fee becomes NaN for the service to refuse", () => {
    const form = new FormData();
    form.set("parentMode", "link");
    form.set("parentId", "p1");
    form.set("parentName", "ignored");
    form.append("groupId", "g1");
    form.set("fee:g1", "abc");
    const out = registerInputFromForm(form);
    expect(out.parent).toEqual({ mode: "link", parentId: "p1" });
    expect(Number.isNaN(out.groups[0].monthlyFeeOverride)).toBe(true);
  });
});
