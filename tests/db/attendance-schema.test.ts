import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { attendance, classSessions, groups, studentCards, students } from "@/db/schema";
import { createFixture, makeGroup, makeStudent, type Fixture } from "../helpers/fixtures";
import { closeTestDb } from "../helpers/test-db";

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

describe("attendance schema", () => {
  let fx: Fixture;
  beforeAll(async () => {
    fx = await createFixture();
  });
  afterAll(async () => {
    await closeTestDb(fx.db);
  });

  async function session(groupId: string, date = "2026-12-14") {
    const [row] = await fx.db
      .insert(classSessions)
      .values({ centerId: fx.miamiId, groupId, date })
      .returning();
    return row;
  }

  it("allows one session per group and date", async () => {
    const g = await makeGroup(fx, "miami");
    await session(g.id);
    const err = await failure(
      fx.db.insert(classSessions).values({ centerId: fx.miamiId, groupId: g.id, date: "2026-12-14" }),
    );
    expect(err?.code).toBe("23505");
    expect(err?.constraint).toBe("class_sessions_group_date_unique");
    await session(g.id, "2026-12-15");
  });

  it("allows one attendance row per session and student", async () => {
    const g = await makeGroup(fx, "miami");
    const s = await makeStudent(fx, "miami");
    const sess = await session(g.id);
    const row = { centerId: fx.miamiId, sessionId: sess.id, studentId: s.id, status: "present" as const, method: "scan" as const };
    await fx.db.insert(attendance).values(row);
    const err = await failure(fx.db.insert(attendance).values(row));
    expect(err?.constraint).toBe("attendance_session_student_unique");
  });

  it("refuses a session whose group is in another center", async () => {
    const g = await makeGroup(fx, "seouf");
    const err = await failure(
      fx.db.insert(classSessions).values({ centerId: fx.miamiId, groupId: g.id, date: "2026-12-14" }),
    );
    expect(err?.code).toBe("23503");
    expect(err?.constraint).toBe("class_sessions_group_fk");
  });

  it("checks status and method values", async () => {
    const g = await makeGroup(fx, "miami");
    const s = await makeStudent(fx, "miami");
    const sess = await session(g.id);
    const base = { centerId: fx.miamiId, sessionId: sess.id, studentId: s.id };
    const bad1 = await failure(
      fx.db.insert(attendance).values({ ...base, status: "left" as never, method: "scan" }),
    );
    expect(bad1?.constraint).toBe("attendance_status_check");
    const bad2 = await failure(
      fx.db.insert(attendance).values({ ...base, status: "present", method: "camera" as never }),
    );
    expect(bad2?.constraint).toBe("attendance_method_check");
  });

  it("cascades a student's rows when the student is deleted", async () => {
    const g = await makeGroup(fx, "miami");
    const s = await makeStudent(fx, "miami");
    const sess = await session(g.id);
    await fx.db
      .insert(attendance)
      .values({ centerId: fx.miamiId, sessionId: sess.id, studentId: s.id, status: "late", method: "manual", guest: true });
    // An active card must go first (its check forbids a null student), as the purge does.
    await fx.db.delete(studentCards).where(eq(studentCards.studentId, s.id));
    await fx.db.delete(students).where(eq(students.id, s.id));
    const rows = await fx.db.select().from(attendance).where(eq(attendance.sessionId, sess.id));
    expect(rows).toHaveLength(0);
  });

  it("refuses to delete a group that has a session", async () => {
    const g = await makeGroup(fx, "miami");
    await session(g.id);
    const err = await failure(fx.db.delete(groups).where(eq(groups.id, g.id)));
    expect(err?.code).toBe("23001"); // restrict
  });
});
