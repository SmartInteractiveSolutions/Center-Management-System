import { and, eq } from "drizzle-orm";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { activityLog, centers, studentCards, students } from "@/db/schema";
import { AppError, ForbiddenError, NotFoundError, ValidationError } from "@/lib/errors";
import type { Actor } from "@/server/actor";
import type { CenterScope } from "@/server/scope";
import {
  assignNewCard,
  getStudentCardPrintData,
  lookupCard,
  lookupCardForStudent,
  reprintRecorded,
} from "@/server/students/cards";
import { createFixture, makeActor, makeBatch, makeStudent, type Fixture } from "../../helpers/fixtures";
import { testScope } from "../../helpers/scope";

let fx: Fixture;
let owner: Actor;
let viewer: Actor;
let editor: Actor;
let miami: CenterScope;
let seouf: CenterScope;
let all: CenterScope;

beforeAll(async () => {
  fx = await createFixture();
  owner = await makeActor(fx, { role: "owner", username: "owner1" });
  viewer = await makeActor(fx, { role: "staff", center: "miami", username: "mviewer", permissions: ["students.view"] });
  editor = await makeActor(fx, {
    role: "staff",
    center: "miami",
    username: "meditor",
    permissions: ["students.view", "students.edit"],
  });
  miami = await testScope(fx, fx.miamiId);
  seouf = await testScope(fx, fx.seoufId);
  all = await testScope(fx, "all");
});

async function failure(p: Promise<unknown>) {
  const err = await p.then(() => null, (e: unknown) => e);
  expect(err).not.toBeNull();
  return err;
}

async function cardsOf(studentId: string) {
  return fx.db
    .select({ code: studentCards.code, status: studentCards.status, reason: studentCards.retiredReason })
    .from(studentCards)
    .where(eq(studentCards.studentId, studentId));
}

describe("assignNewCard", () => {
  it("assignNewCard retires the old card as lost, activates the new one, keeps students.code; lookupCard(old) → retired with currentCode = new", async () => {
    const s = await makeStudent(fx, "miami", { name: "يوسف" });
    const [fresh] = (await makeBatch(fx, "miami", 1)).codes;

    const out = await assignNewCard(fx.db, editor, miami, s.id, fresh.toLowerCase().replace("-", ""));
    expect(out).toEqual({ from: s.code, to: fresh });

    const [old] = await fx.db.select().from(studentCards).where(eq(studentCards.code, s.code));
    expect(old.status).toBe("retired");
    expect(old.retiredReason).toBe("lost");
    expect(old.retiredAt).not.toBeNull();
    expect(old.studentId).toBe(s.id);
    const [now] = await fx.db.select().from(studentCards).where(eq(studentCards.code, fresh));
    expect(now.status).toBe("active");
    expect(now.studentId).toBe(s.id);
    expect(now.assignedAt).not.toBeNull();

    const [row] = await fx.db.select({ code: students.code }).from(students).where(eq(students.id, s.id));
    expect(row.code).toBe(s.code);

    expect(await lookupCard(fx.db, editor, miami, s.code)).toEqual({
      kind: "retired",
      code: s.code,
      reason: "lost",
      studentId: s.id,
      studentName: "يوسف",
      currentCode: fresh,
    });
    expect(await lookupCard(fx.db, editor, miami, fresh)).toMatchObject({ kind: "active", studentId: s.id });

    const logged = await fx.db
      .select()
      .from(activityLog)
      .where(and(eq(activityLog.entityId, s.id), eq(activityLog.action, "student.card_replace")));
    expect(logged).toHaveLength(1);
    expect(logged[0].details).toEqual({ from: s.code, to: fresh });
  });

  it("assignNewCard with a used, retired or Seouf card is refused; nothing changes", async () => {
    const s = await makeStudent(fx, "miami");
    const other = await makeStudent(fx, "miami");
    // A retired card: another student's lost one.
    const [spare] = (await makeBatch(fx, "miami", 1)).codes;
    await assignNewCard(fx.db, editor, miami, other.id, spare);
    const [seoufBlank] = (await makeBatch(fx, "seouf", 1)).codes;
    const before = await cardsOf(s.id);

    const cases: [unknown, string][] = [
      [other.code, "cardRetired"],
      [spare, "cardInUse"],
      [s.code, "cardInUse"],
      [seoufBlank, "cardOtherBranch"],
      ["M-999998", "cardNotIssued"],
      ["hello", "invalid"],
    ];
    for (const [raw, code] of cases) {
      const err = await failure(assignNewCard(fx.db, editor, miami, s.id, raw));
      expect(err, String(raw)).toBeInstanceOf(ValidationError);
      expect((err as ValidationError).payload.code, String(raw)).toBe(code);
    }
    expect(await cardsOf(s.id)).toEqual(before);
    const [seoufCard] = await fx.db.select().from(studentCards).where(eq(studentCards.code, seoufBlank));
    expect(seoufCard.status).toBe("blank");
  });

  it("two desks link one blank card to two students at once: one succeeds, the other gets cardInUse", async () => {
    const a = await makeStudent(fx, "miami");
    const b = await makeStudent(fx, "miami");
    const [fresh] = (await makeBatch(fx, "miami", 1)).codes;
    const results = await Promise.allSettled([
      assignNewCard(fx.db, editor, miami, a.id, fresh),
      assignNewCard(fx.db, owner, miami, b.id, fresh),
    ]);
    const ok = results.filter((r) => r.status === "fulfilled");
    const failed = results.filter((r): r is PromiseRejectedResult => r.status === "rejected");
    expect(ok).toHaveLength(1);
    expect(failed).toHaveLength(1);
    expect(failed[0].reason).toBeInstanceOf(ValidationError);
    expect((failed[0].reason as ValidationError).payload.code).toBe("cardInUse");

    // The card went to exactly one of them; the other still holds its own card.
    const [card] = await fx.db.select().from(studentCards).where(eq(studentCards.code, fresh));
    expect(card.status).toBe("active");
    const winner = card.studentId === a.id ? a : b;
    const loser = winner === a ? b : a;
    expect(card.studentId).toBe(winner.id);
    expect(await cardsOf(loser.id)).toEqual([{ code: loser.code, status: "active", reason: null }]);
    const logged = await fx.db
      .select()
      .from(activityLog)
      .where(and(eq(activityLog.action, "student.card_replace"), eq(activityLog.entityId, loser.id)));
    expect(logged).toEqual([]);
  });

  it("refuses a deleted student (not found); nothing changes, and the reprint stays allowed", async () => {
    const s = await makeStudent(fx, "miami");
    const [fresh] = (await makeBatch(fx, "miami", 1)).codes;
    await fx.db.update(students).set({ deletedAt: new Date() }).where(eq(students.id, s.id));
    const before = await cardsOf(s.id);
    expect(await failure(assignNewCard(fx.db, editor, miami, s.id, fresh))).toBeInstanceOf(NotFoundError);
    expect(await cardsOf(s.id)).toEqual(before);
    const [card] = await fx.db.select().from(studentCards).where(eq(studentCards.code, fresh));
    expect(card.status).toBe("blank");

    expect((await getStudentCardPrintData(fx.db, editor, miami, s.id)).code).toBe(s.code);
    await reprintRecorded(fx.db, editor, miami, s.id);
  });

  it("needs students.edit, and a Seouf student from Miami is not found", async () => {
    const s = await makeStudent(fx, "miami");
    const [fresh] = (await makeBatch(fx, "miami", 1)).codes;
    expect(await failure(assignNewCard(fx.db, viewer, miami, s.id, fresh))).toBeInstanceOf(ForbiddenError);
    const seoufStudent = await makeStudent(fx, "seouf");
    expect(await failure(assignNewCard(fx.db, owner, miami, seoufStudent.id, fresh))).toBeInstanceOf(NotFoundError);
    expect(await failure(assignNewCard(fx.db, owner, seouf, s.id, fresh))).toBeInstanceOf(NotFoundError);
    expect(await failure(assignNewCard(fx.db, owner, miami, "not-a-uuid", fresh))).toBeInstanceOf(NotFoundError);
  });
});

describe("lookupCardForStudent", () => {
  it("reads the scan in the student's own branch, as lookupCard does, in All branches too", async () => {
    const s = await makeStudent(fx, "miami", { name: "منى" });
    const other = await makeStudent(fx, "miami", { name: "هادي" });
    const [blank, spare] = (await makeBatch(fx, "miami", 2)).codes;
    await assignNewCard(fx.db, editor, miami, other.id, spare);
    const [seoufBlank] = (await makeBatch(fx, "seouf", 1)).codes;

    // A Miami desk in its branch, and the owner in "All branches".
    for (const [actor, scope] of [[editor, miami], [owner, all]] as const) {
      const look = (raw: unknown) => lookupCardForStudent(fx.db, actor, scope, s.id, raw);
      expect(await look(blank.toLowerCase())).toEqual({ kind: "blank", code: blank });
      expect(await look(spare)).toMatchObject({ kind: "active", studentId: other.id, studentName: "هادي" });
      expect(await look(other.code)).toMatchObject({ kind: "retired", reason: "lost", currentCode: spare });
      expect(await look(seoufBlank)).toEqual({ kind: "otherBranch" });
      expect(await look("M-999997")).toEqual({ kind: "unknown" });
      expect(await look("hello")).toEqual({ kind: "invalid" });
    }
    // Only reads.
    const [card] = await fx.db.select().from(studentCards).where(eq(studentCards.code, blank));
    expect(card.status).toBe("blank");
  });

  it("needs students.edit; a student outside the scope is not found", async () => {
    const s = await makeStudent(fx, "miami");
    const [blank] = (await makeBatch(fx, "miami", 1)).codes;
    expect(await failure(lookupCardForStudent(fx.db, viewer, miami, s.id, blank))).toBeInstanceOf(ForbiddenError);
    expect(await failure(lookupCardForStudent(fx.db, owner, seouf, s.id, blank))).toBeInstanceOf(NotFoundError);
    expect(await failure(lookupCardForStudent(fx.db, owner, miami, "not-a-uuid", blank))).toBeInstanceOf(NotFoundError);
  });
});

describe("reprint", () => {
  it("getStudentCardPrintData gives the current card and the branch; reprintRecorded only records", async () => {
    const s = await makeStudent(fx, "miami");
    await fx.db
      .update(centers)
      .set({ phones: "0100 111 2222 / 0222 / 03 5551234", address: "Miami" })
      .where(eq(centers.id, fx.miamiId));
    const data = await getStudentCardPrintData(fx.db, editor, miami, s.id);
    const n = Number(s.code.slice(2));
    expect(data).toMatchObject({
      code: s.code,
      prefix: "M",
      firstNumber: n,
      lastNumber: n,
      branchPhone: "01001112222",
      branchPhones: ["01001112222", "035551234"],
      branchAddress: "Miami",
      loginUrl: expect.stringMatching(/^https?:\/\/[^/]+\/ar\/login$/),
      linksUrl: expect.stringMatching(/^https?:\/\/[^/]+\/ar\/links$/),
    });
    expect(data.branchName).toBeTruthy();

    const before = await cardsOf(s.id);
    await reprintRecorded(fx.db, editor, miami, s.id);
    expect(await cardsOf(s.id)).toEqual(before);
    const logged = await fx.db
      .select()
      .from(activityLog)
      .where(and(eq(activityLog.entityId, s.id), eq(activityLog.action, "student.card_reprint")));
    expect(logged).toHaveLength(1);
    expect(logged[0].details).toEqual({ code: s.code });
  });

  it("a branch with no phone gives branchPhone null, as the batch download does", async () => {
    const s = await makeStudent(fx, "seouf");
    await fx.db.update(centers).set({ phones: null, address: null }).where(eq(centers.id, fx.seoufId));
    const data = await getStudentCardPrintData(fx.db, owner, seouf, s.id);
    expect(data).toMatchObject({ branchPhone: null, branchPhones: [], branchAddress: null });
  });

  it("a reprint is refused with siteUrlNotSet when production has no site address", async () => {
    const s = await makeStudent(fx, "miami");
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("SITE_URL", "");
    try {
      const err = await failure(getStudentCardPrintData(fx.db, editor, miami, s.id));
      expect((err as AppError).payload).toEqual({ code: "siteUrlNotSet" });
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("needs students.edit; another branch's student is not found", async () => {
    const s = await makeStudent(fx, "miami");
    expect(await failure(getStudentCardPrintData(fx.db, viewer, miami, s.id))).toBeInstanceOf(ForbiddenError);
    expect(await failure(reprintRecorded(fx.db, viewer, miami, s.id))).toBeInstanceOf(ForbiddenError);
    expect(await failure(getStudentCardPrintData(fx.db, owner, seouf, s.id))).toBeInstanceOf(NotFoundError);
    expect(await failure(reprintRecorded(fx.db, owner, seouf, s.id))).toBeInstanceOf(NotFoundError);
  });
});
