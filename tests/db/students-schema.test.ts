import { PGlite } from "@electric-sql/pglite";
import { and, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  enrollments,
  groups,
  levels,
  parents,
  rooms,
  studentCards,
  students,
  subjects,
  teachers,
} from "@/db/schema";
import { createFixture, makeBatch, makeParent, makeStudent, type Fixture } from "../helpers/fixtures";
import { migrateTo } from "../helpers/migrate-to";
import { closeTestDb, migrationsFolder } from "../helpers/test-db";

/** The SQLSTATE and constraint name of a driver error, found by walking `cause`. */
function pgError(err: unknown): { code?: string; constraint?: string } {
  let cur: unknown = err;
  while (cur && typeof cur === "object") {
    const e = cur as { code?: unknown; constraint?: unknown; cause?: unknown };
    if (typeof e.code === "string" && /^[0-9A-Z]{5}$/.test(e.code)) {
      return { code: e.code, constraint: typeof e.constraint === "string" ? e.constraint : undefined };
    }
    cur = e.cause;
  }
  return {};
}

async function failure(p: PromiseLike<unknown>): Promise<{ code?: string; constraint?: string } | null> {
  try {
    await p;
  } catch (err) {
    return pgError(err);
  }
  return null;
}

describe("stage 5 schema", () => {
  let fx: Fixture;

  beforeAll(async () => {
    fx = await createFixture();
  });
  afterAll(async () => {
    await closeTestDb(fx.db);
  });

  it("student_cards_one_active rejects a second active card for one student", async () => {
    const student = await makeStudent(fx, "miami");
    const batch = await makeBatch(fx, "miami", 2);
    const [spare] = await fx.db
      .select({ id: studentCards.id })
      .from(studentCards)
      .where(and(eq(studentCards.batchId, batch.id), eq(studentCards.status, "blank")))
      .limit(1);
    const activate = fx.db
      .update(studentCards)
      .set({ status: "active", studentId: student.id, assignedAt: new Date() })
      .where(eq(studentCards.id, spare.id));
    expect(await failure(activate)).toEqual({ code: "23505", constraint: "student_cards_one_active" });
    // Retiring the first card frees the slot.
    await fx.db
      .update(studentCards)
      .set({ status: "retired", retiredReason: "lost", retiredAt: new Date() })
      .where(eq(studentCards.id, student.cardId));
    await fx.db
      .update(studentCards)
      .set({ status: "active", studentId: student.id, assignedAt: new Date() })
      .where(eq(studentCards.id, spare.id));
  });

  it("enrollments_one_open rejects a second open enrolment in the same group but allows one after the first ends", async () => {
    const student = await makeStudent(fx, "miami");
    const centerId = fx.miamiId;
    const [subject] = await fx.db.insert(subjects).values({ centerId, name: "رياضة" }).returning();
    const [teacher] = await fx.db.insert(teachers).values({ centerId, name: "أ. علي" }).returning();
    const [room] = await fx.db.insert(rooms).values({ centerId, name: "قاعة 1", capacity: 20 }).returning();
    const [group] = await fx.db
      .insert(groups)
      .values({
        centerId,
        levelId: student.levelId,
        subjectId: subject.id,
        teacherId: teacher.id,
        roomId: room.id,
        weekdays: [6],
        startTime: "15:00",
        endTime: "16:00",
        monthlyFee: 20000,
      })
      .returning();
    const enrol = () =>
      fx.db
        .insert(enrollments)
        .values({ centerId, studentId: student.id, groupId: group.id, startDate: "2026-12-01" })
        .returning({ id: enrollments.id });
    const [first] = await enrol();
    expect(await failure(enrol())).toEqual({ code: "23505", constraint: "enrollments_one_open" });
    await fx.db.update(enrollments).set({ endDate: "2026-12-05" }).where(eq(enrollments.id, first.id));
    await enrol();
    expect(await failure(enrol())).toEqual({ code: "23505", constraint: "enrollments_one_open" });
    // An end date before the start is refused.
    const bad = fx.db
      .insert(enrollments)
      .values({ centerId, studentId: student.id, groupId: group.id, startDate: "2026-12-10", endDate: "2026-12-09" });
    expect((await failure(bad))?.code).toBe("23514");
  });

  it("parents_center_phone_unique allows the same phone in Miami and Seouf and again after the first is soft-deleted", async () => {
    const phone = "01011112222";
    const miamiParent = await makeParent(fx, "miami", { name: "أم أحمد", phone });
    await makeParent(fx, "seouf", { name: "أم أحمد", phone });
    expect(await failure(makeParent(fx, "miami", { name: "أبو أحمد", phone }))).toEqual({
      code: "23505",
      constraint: "parents_center_phone_unique",
    });
    await fx.db.update(parents).set({ deletedAt: new Date() }).where(eq(parents.id, miamiParent.id));
    await makeParent(fx, "miami", { name: "أبو أحمد", phone });
  });

  it("students code check rejects 'M000123' and accepts 'M-000123'", async () => {
    const [level] = await fx.db.insert(levels).values({ centerId: fx.miamiId, name: "تالتة ثانوي" }).returning();
    const parent = await makeParent(fx, "miami", { name: "ولي أمر", phone: "01099998888" });
    const insert = (code: string) =>
      fx.db
        .insert(students)
        .values({ centerId: fx.miamiId, code, fullName: "طالب", levelId: level.id, parentId: parent.id });
    expect(await failure(insert("M000123"))).toEqual({ code: "23514", constraint: "students_code_check" });
    await insert("M-000123");
  });

  it("keeps a student's level and parent in the student's branch", async () => {
    const miami = await makeStudent(fx, "miami");
    const [seoufLevel] = await fx.db.insert(levels).values({ centerId: fx.seoufId, name: "أولى" }).returning();
    const wrongLevel = fx.db
      .insert(students)
      .values({ centerId: fx.miamiId, code: "M-999990", fullName: "x", levelId: seoufLevel.id, parentId: miami.parentId });
    expect((await failure(wrongLevel))?.code).toBe("23503");
  });
});

describe("test fixtures for students", () => {
  let fx: Fixture;

  beforeAll(async () => {
    fx = await createFixture();
  });
  afterAll(async () => {
    await closeTestDb(fx.db);
  });

  it("makeBatch numbers cards from the branch letter's last_number and bumps it", async () => {
    const a = await makeBatch(fx, "miami", 3);
    const b = await makeBatch(fx, "miami", 2);
    const s = await makeBatch(fx, "seouf", 1);
    expect([a.firstNumber, a.lastNumber, b.firstNumber, b.lastNumber]).toEqual([1, 3, 4, 5]);
    expect(a.codes).toEqual(["M-000001", "M-000002", "M-000003"]);
    expect(s.codes).toEqual(["S-000001"]);
    const { rows } = await (fx.db as unknown as { $client: PGlite }).$client.query<{ prefix: string; last_number: number }>(
      `select prefix, last_number from code_prefixes order by prefix`,
    );
    expect(rows).toEqual([
      { prefix: "M", last_number: 5 },
      { prefix: "S", last_number: 1 },
    ]);
  });

  it("makeStudent creates its level, parent and an active card, and honours a given code", async () => {
    const s = await makeStudent(fx, "miami");
    expect(s.code).toMatch(/^M-\d{6}$/);
    const [card] = await fx.db.select().from(studentCards).where(eq(studentCards.id, s.cardId));
    expect([card.status, card.code, card.studentId]).toEqual(["active", s.code, s.id]);
    const sibling = await makeStudent(fx, "miami", { parentId: s.parentId, levelId: s.levelId, name: "أخوه" });
    expect([sibling.parentId, sibling.levelId]).toEqual([s.parentId, s.levelId]);
    expect(sibling.code).not.toBe(s.code);

    const given = await makeStudent(fx, "seouf", { code: "S-000500" });
    expect(given.code).toBe("S-000500");
    // The next batch continues after the given number, never reissuing it.
    const next = await makeBatch(fx, "seouf", 1);
    expect(next.firstNumber).toBe(501);
  });

  it("makeBatch refuses a count other than 1 together with a fixed number", async () => {
    await expect(makeBatch(fx, "miami", 3, { number: 900 })).rejects.toThrow(/count must be 1/);
  });
});

describe("migration 0008", () => {
  it("migration 0008 backfills code_prefixes with every existing center's prefix and last_number 0", async () => {
    const client = new PGlite();
    try {
      await migrateTo(client, 7);
      const { rows: inserted } = await client.query<{ id: string; code_prefix: string }>(
        `insert into centers (code, name, code_prefix) values ('miami', 'ميامي', 'M'), ('seouf', 'السيوف', 'S')
         returning id, code_prefix`,
      );
      await migrate(drizzle(client), { migrationsFolder });
      const { rows } = await client.query<{ prefix: string; center_id: string; last_number: number }>(
        `select prefix, center_id, last_number from code_prefixes order by prefix`,
      );
      expect(rows).toHaveLength(2);
      const byPrefix = Object.fromEntries(inserted.map((r) => [r.code_prefix, r.id]));
      expect(rows).toEqual([
        { prefix: "M", center_id: byPrefix.M, last_number: 0 },
        { prefix: "S", center_id: byPrefix.S, last_number: 0 },
      ]);
    } finally {
      await client.close();
    }
  });
});
