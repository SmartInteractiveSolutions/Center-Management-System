import { and, eq, sql } from "drizzle-orm";
import {
  cardBatches,
  centers,
  codePrefixes,
  groups,
  levels,
  parents,
  permissionSets,
  rooms,
  studentCards,
  students,
  subjects,
  teachers,
  user,
} from "@/db/schema";
import { seed } from "@/db/seed";
import type { Db } from "@/db/types";
import type { Permission } from "@/lib/permissions";
import type { Role } from "@/lib/roles";
import { loadActor, type Actor } from "@/server/actor";
import { createAuth, type Auth } from "@/server/auth-config";
import { createAuthUser } from "@/server/auth-users";
import { createTestDb } from "./test-db";

export type Fixture = {
  db: Db;
  auth: Auth;
  miamiId: string;
  seoufId: string;
  developer: Actor;
};

const DEVELOPER = {
  email: "dev@example.test",
  username: "dev",
  password: "dev-password-1",
  name: "Developer",
};

/** A migrated PGlite database seeded with the two centers and the developer. */
export async function createFixture(): Promise<Fixture> {
  const db = await createTestDb();
  const auth = createAuth(db, { withNextCookies: false });
  const { miamiId, seoufId, developerId } = await seed(db, auth, { developer: DEVELOPER });
  const developer = await loadActor(db, developerId);
  if (!developer) throw new Error("fixture developer failed to load");
  return { db, auth, miamiId, seoufId, developer };
}

function centerIdOf(fx: Fixture, center: "miami" | "seouf" | null | undefined): string | null {
  if (!center) return null;
  return center === "miami" ? fx.miamiId : fx.seoufId;
}

/** Inserts a permission set with exactly `permissions` (no write-implies-view added); returns its id. */
export async function makePermissionSet(
  fx: Fixture,
  input: { center: "miami" | "seouf" | null; name: string; permissions: Permission[] },
): Promise<string> {
  const [row] = await fx.db
    .insert(permissionSets)
    .values({ centerId: centerIdOf(fx, input.center), name: input.name, permissions: input.permissions })
    .returning({ id: permissionSets.id });
  return row.id;
}

export type MakeActorInput = {
  role: Role;
  center?: "miami" | "seouf";
  username: string;
  /** Staff only: put in a new set named `set-<username>` of the actor's branch. */
  permissions?: Permission[];
  /** Links an existing set (see `makePermissionSet`). */
  permissionSetId?: string;
};

/** Creates a login (password "secret123"), links its permission set and returns its actor. */
export async function makeActor(fx: Fixture, input: MakeActorInput): Promise<Actor> {
  const centerId = centerIdOf(fx, input.center);
  const { id } = await createAuthUser(fx.auth, {
    username: input.username,
    password: "secret123",
    name: input.username,
    role: input.role,
    centerId,
  });
  let setId = input.permissionSetId;
  if (input.permissions?.length) {
    if (input.role !== "staff") throw new Error(`makeActor: only staff hold permissions (${input.username})`);
    if (setId) throw new Error(`makeActor: give permissions or permissionSetId, not both (${input.username})`);
    setId = await makePermissionSet(fx, {
      center: input.center ?? null,
      name: `set-${input.username}`,
      permissions: input.permissions,
    });
  }
  if (setId) await fx.db.update(user).set({ permissionSetId: setId }).where(eq(user.id, id));
  const actor = await loadActor(fx.db, id);
  if (!actor) throw new Error(`actor ${input.username} failed to load`);
  return actor;
}

// Stage 5 fixtures: rows inserted directly, with no permission checks.

type Branch = "miami" | "seouf";

const pad6 = (n: number) => String(n).padStart(6, "0");

async function branchPrefix(fx: Fixture, center: Branch): Promise<{ centerId: string; prefix: string }> {
  const centerId = centerIdOf(fx, center)!;
  const [row] = await fx.db.select({ prefix: centers.codePrefix }).from(centers).where(eq(centers.id, centerId));
  return { centerId, prefix: row.prefix };
}

export type MadeBatch = { id: string; firstNumber: number; lastNumber: number; codes: string[] };

/**
 * A batch of `count` blank cards, numbered like `createCardBatch`: under a lock on the
 * branch letter's `code_prefixes` row, from `last_number + 1`, which is then bumped. So
 * fixture cards never collide with service-made batches. `number`, when given, makes a
 * one-card batch for exactly that number instead (`count` must then be 1; used by
 * `makeStudent({ code })`); the letter's `last_number` is raised to it if lower, so later
 * batches continue after it.
 */
export async function makeBatch(
  fx: Fixture,
  center: Branch,
  count: number,
  opts: { number?: number } = {},
): Promise<MadeBatch> {
  if (opts.number !== undefined && count !== 1) {
    throw new Error(`makeBatch: { number } makes a one-card batch; count must be 1, not ${count}`);
  }
  const { centerId, prefix } = await branchPrefix(fx, center);
  return fx.db.transaction(async (tx) => {
    const [letter] = await tx
      .select({ lastNumber: codePrefixes.lastNumber })
      .from(codePrefixes)
      .where(and(eq(codePrefixes.prefix, prefix), eq(codePrefixes.centerId, centerId)))
      .for("update");
    if (!letter) throw new Error(`makeBatch: no code_prefixes row for ${prefix} (${center})`);
    const firstNumber = opts.number ?? letter.lastNumber + 1;
    const lastNumber = opts.number ?? letter.lastNumber + count;
    const size = lastNumber - firstNumber + 1;
    if (opts.number === undefined || opts.number > letter.lastNumber) {
      await tx
        .update(codePrefixes)
        .set({ lastNumber: Math.max(letter.lastNumber, lastNumber) })
        .where(eq(codePrefixes.prefix, prefix));
    }
    const [batch] = await tx
      .insert(cardBatches)
      .values({ centerId, firstNumber, lastNumber, count: size })
      .returning({ id: cardBatches.id });
    const numbers = Array.from({ length: size }, (_, i) => firstNumber + i);
    const codes = numbers.map((n) => `${prefix}-${pad6(n)}`);
    await tx
      .insert(studentCards)
      .values(numbers.map((number, i) => ({ centerId, batchId: batch.id, number, code: codes[i] })));
    return { id: batch.id, firstNumber, lastNumber, codes };
  });
}

/** A parent of the branch; `phone` is stored as given (digits only). */
export async function makeParent(
  fx: Fixture,
  center: Branch,
  input: { name: string; phone: string },
): Promise<{ id: string }> {
  const [row] = await fx.db
    .insert(parents)
    .values({ centerId: centerIdOf(fx, center)!, name: input.name, phone: input.phone })
    .returning({ id: parents.id });
  return row;
}

/**
 * A group of the branch with its own subject, teacher and room (unique names); creates a
 * level unless given. Active unless `active: false`. Fee 200 pounds unless given.
 */
export async function makeGroup(
  fx: Fixture,
  center: Branch,
  input: { levelId?: string; active?: boolean; monthlyFee?: number; capacity?: number } = {},
): Promise<{ id: string; levelId: string; roomId: string }> {
  const centerId = centerIdOf(fx, center)!;
  const seq = ++fixtureSeq;
  const levelId =
    input.levelId ??
    (await fx.db.insert(levels).values({ centerId, name: `مستوى ${seq}` }).returning({ id: levels.id }))[0].id;
  const [subject] = await fx.db.insert(subjects).values({ centerId, name: `مادة ${seq}` }).returning();
  const [teacher] = await fx.db.insert(teachers).values({ centerId, name: `مدرس ${seq}` }).returning();
  const [room] = await fx.db
    .insert(rooms)
    .values({ centerId, name: `قاعة ${seq}`, capacity: input.capacity ?? 30 })
    .returning();
  const [group] = await fx.db
    .insert(groups)
    .values({
      centerId,
      levelId,
      subjectId: subject.id,
      teacherId: teacher.id,
      roomId: room.id,
      weekdays: [6],
      startTime: "15:00",
      endTime: "16:00",
      monthlyFee: input.monthlyFee ?? 20000,
      active: input.active ?? true,
    })
    .returning({ id: groups.id });
  return { id: group.id, levelId, roomId: room.id };
}

/** A login (role `student` or `parent`) linked to the student or parent row; returns the user id. */
export async function makeLogin(
  fx: Fixture,
  center: Branch,
  target: { studentId: string } | { parentId: string },
  username: string,
): Promise<string> {
  const isStudent = "studentId" in target;
  const { id } = await createAuthUser(fx.auth, {
    username,
    password: "secret123",
    name: username,
    role: isStudent ? "student" : "parent",
    centerId: centerIdOf(fx, center),
  });
  if (isStudent) await fx.db.update(students).set({ userId: id }).where(eq(students.id, target.studentId));
  else await fx.db.update(parents).set({ userId: id }).where(eq(parents.id, target.parentId));
  return id;
}

export type MadeStudent = { id: string; code: string; cardId: string; parentId: string; levelId: string };

let fixtureSeq = 0;

/**
 * An active student holding an active card. Creates a level, a parent (unique phone) and a
 * one-card batch unless given. `code` picks the card: a blank card with that code is used,
 * otherwise a card with that number is made (it must be the branch's letter).
 */
export async function makeStudent(
  fx: Fixture,
  center: Branch,
  input: { name?: string; levelId?: string; parentId?: string; code?: string } = {},
): Promise<MadeStudent> {
  const { centerId, prefix } = await branchPrefix(fx, center);
  const seq = ++fixtureSeq;
  const levelId =
    input.levelId ??
    (
      await fx.db
        .insert(levels)
        .values({ centerId, name: `مستوى ${seq}` })
        .returning({ id: levels.id })
    )[0].id;
  const parentId =
    input.parentId ??
    (await makeParent(fx, center, { name: `ولي أمر ${seq}`, phone: `0109${String(seq).padStart(7, "0")}` })).id;

  let code = input.code;
  if (code === undefined) {
    code = (await makeBatch(fx, center, 1)).codes[0];
  } else {
    const match = /^([A-Z]{1,3})-(\d{6})$/.exec(code);
    if (!match || match[1] !== prefix) throw new Error(`makeStudent: ${code} is not a ${center} code`);
    const [existing] = await fx.db
      .select({ status: studentCards.status })
      .from(studentCards)
      .where(eq(studentCards.code, code));
    if (!existing) await makeBatch(fx, center, 1, { number: Number(match[2]) });
    else if (existing.status !== "blank") throw new Error(`makeStudent: card ${code} is not blank`);
  }

  return fx.db.transaction(async (tx) => {
    const [student] = await tx
      .insert(students)
      .values({ centerId, code, fullName: input.name ?? `طالب ${seq}`, levelId, parentId })
      .returning({ id: students.id });
    const [card] = await tx
      .update(studentCards)
      .set({ status: "active", studentId: student.id, assignedAt: sql`now()` })
      .where(and(eq(studentCards.code, code), eq(studentCards.status, "blank")))
      .returning({ id: studentCards.id });
    if (!card) throw new Error(`makeStudent: card ${code} is not blank`);
    return { id: student.id, code, cardId: card.id, parentId, levelId };
  });
}
