import { and, eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { activityLog, centers, studentCards, students } from "@/db/schema";
import { ForbiddenError, NotFoundError, ValidationError } from "@/lib/errors";
import type { Actor } from "@/server/actor";
import type { CenterScope } from "@/server/scope";
import {
  assignNewCard,
  getStudentCardPrintData,
  lookupCard,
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

describe("reprint", () => {
  it("getStudentCardPrintData gives the current card and the branch; reprintRecorded only records", async () => {
    const s = await makeStudent(fx, "miami");
    await fx.db.update(centers).set({ phones: "0100 111 2222 / 0222" }).where(eq(centers.id, fx.miamiId));
    const data = await getStudentCardPrintData(fx.db, editor, miami, s.id);
    const n = Number(s.code.slice(2));
    expect(data).toMatchObject({ code: s.code, prefix: "M", firstNumber: n, lastNumber: n, branchPhone: "01001112222" });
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
    await fx.db.update(centers).set({ phones: null }).where(eq(centers.id, fx.seoufId));
    expect((await getStudentCardPrintData(fx.db, owner, seouf, s.id)).branchPhone).toBeNull();
  });

  it("needs students.edit; another branch's student is not found", async () => {
    const s = await makeStudent(fx, "miami");
    expect(await failure(getStudentCardPrintData(fx.db, viewer, miami, s.id))).toBeInstanceOf(ForbiddenError);
    expect(await failure(reprintRecorded(fx.db, viewer, miami, s.id))).toBeInstanceOf(ForbiddenError);
    expect(await failure(getStudentCardPrintData(fx.db, owner, seouf, s.id))).toBeInstanceOf(NotFoundError);
    expect(await failure(reprintRecorded(fx.db, owner, seouf, s.id))).toBeInstanceOf(NotFoundError);
  });
});
