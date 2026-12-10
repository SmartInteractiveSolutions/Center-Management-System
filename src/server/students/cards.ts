import { and, desc, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { cardBatches, centers, codePrefixes, studentCards, students, user } from "@/db/schema";
import type { Db, Executor } from "@/db/types";
import { toWesternDigits, parseWholeNumber } from "@/lib/digits";
import { ForbiddenError, NotFoundError, ValidationError } from "@/lib/errors";
import { canAny, canManageCards } from "@/lib/permissions";
import { MAX_CODE_NUMBER, formatStudentCode, parseScannedCode } from "@/lib/student-code";
import { recordActivity } from "../activity";
import type { Actor } from "../actor";
import { centerFilter, isUuid, requireWriteCenter, type CenterScope } from "../scope";
import { parseInput } from "../validate";

// Card batches and card lookup (spec §5). Batches are never edited or deleted.

export const BATCH_COUNT = { min: 1, max: 10_000 } as const;
export const BATCH_NOTE_MAX = 60;

export type CardBatchRow = {
  id: string;
  centerId: string;
  centerName: string;
  centerNameEn: string | null;
  firstCode: string;
  lastCode: string;
  count: number;
  note: string | null;
  createdAt: Date;
  createdByName: string | null;
  blank: number;
  active: number;
  retired: number;
};

export type CardSummary = { blank: number; active: number; retired: number };

export type BatchPrintData = {
  prefix: string;
  firstNumber: number;
  lastNumber: number;
  branchName: string;
  branchNameEn: string | null;
  branchPhone: string | null;
};

export type CardLookup =
  | { kind: "invalid" }
  /** This branch's letter, but the number was never issued. */
  | { kind: "unknown" }
  /** A letter that isn't this branch's; nothing else is told, so no other branch's data leaks. */
  | { kind: "otherBranch" }
  | { kind: "blank"; code: string }
  | { kind: "active"; code: string; studentId: string; studentName: string; studentCode: string; deleted: boolean }
  | {
      kind: "retired";
      code: string;
      reason: "lost" | "term";
      studentId: string | null;
      studentName: string | null;
      currentCode: string | null;
    };

function requireCardManager(actor: Actor): void {
  if (!canManageCards(actor)) throw new ForbiddenError();
}

/** Any count outside 1-10000, or anything that isn't a whole number, reads as `batchCountRange`. */
const count = z.unknown().transform((v, ctx) => {
  const n = typeof v === "number" ? v : typeof v === "string" ? parseWholeNumber(v) : null;
  if (n === null || !Number.isInteger(n) || n < BATCH_COUNT.min || n > BATCH_COUNT.max) {
    ctx.addIssue({ code: "custom", message: "batchCountRange" });
    return z.NEVER;
  }
  return n;
});

const batchSchema = z.object({
  count,
  note: z
    .string("invalid")
    .trim()
    .max(BATCH_NOTE_MAX, "tooLong")
    .optional()
    .nullable()
    .transform((v) => (v ? v : null)),
});

/**
 * Reserves the branch's next `count` numbers and creates one blank card per number. The
 * branch letter's `code_prefixes` row is locked for the whole transaction, so two batches
 * at once queue up and never overlap; numbers continue after the highest ever issued.
 */
export async function createCardBatch(
  db: Db,
  actor: Actor,
  scope: CenterScope,
  input: { count: unknown; note?: unknown },
): Promise<{ id: string; firstCode: string; lastCode: string }> {
  requireCardManager(actor);
  const centerId = requireWriteCenter(scope);
  const data = parseInput(batchSchema, input, { maxLengths: { note: BATCH_NOTE_MAX } });

  return db.transaction(async (tx) => {
    const prefix = await branchPrefix(tx, centerId);

    const [letter] = await tx
      .select({ lastNumber: codePrefixes.lastNumber, centerId: codePrefixes.centerId })
      .from(codePrefixes)
      .where(eq(codePrefixes.prefix, prefix))
      .for("update");
    // Every branch claims its letter when it is created (and the seed and migration add them).
    if (!letter || letter.centerId !== centerId) throw new Error(`no code_prefixes row for branch letter ${prefix}`);

    const first = letter.lastNumber + 1;
    const last = letter.lastNumber + data.count;
    if (last > MAX_CODE_NUMBER) {
      throw new ValidationError("codesExhausted", { count: { code: "codesExhausted" } });
    }

    const [batch] = await tx
      .insert(cardBatches)
      .values({ centerId, firstNumber: first, lastNumber: last, count: data.count, note: data.note, createdBy: actor.userId })
      .returning({ id: cardBatches.id });

    await tx.execute(sql`
      insert into ${studentCards} (center_id, batch_id, number, code)
      select ${centerId}::uuid, ${batch.id}::uuid, n, ${prefix}::text || '-' || lpad(n::text, 6, '0')
      from generate_series(${first}::int, ${last}::int) as n
    `);

    await tx.update(codePrefixes).set({ lastNumber: last }).where(eq(codePrefixes.prefix, prefix));

    await recordActivity(tx, {
      actor,
      centerId,
      action: "card_batch.create",
      entity: "card_batch",
      entityId: batch.id,
      details: { first, last, count: data.count },
    });

    return { id: batch.id, firstCode: formatStudentCode(prefix, first), lastCode: formatStudentCode(prefix, last) };
  });
}

const stateCount = (status: "blank" | "active" | "retired") =>
  sql<number>`count(*) filter (where ${studentCards.status} = ${status})`.mapWith(Number);

/** The scope's batches, newest first, each with its cards counted by state. */
export async function listCardBatches(db: Db, actor: Actor, scope: CenterScope): Promise<CardBatchRow[]> {
  requireCardManager(actor);
  const counts = db
    .select({
      batchId: studentCards.batchId,
      // Aliases unique in the outer query: an aggregate alias renders unqualified there, and centers has `active`.
      blank: stateCount("blank").as("batch_blank"),
      active: stateCount("active").as("batch_active"),
      retired: stateCount("retired").as("batch_retired"),
    })
    .from(studentCards)
    .where(centerFilter(studentCards.centerId, scope))
    .groupBy(studentCards.batchId)
    .as("counts");

  const rows = await db
    .select({
      id: cardBatches.id,
      centerId: cardBatches.centerId,
      centerName: centers.name,
      centerNameEn: centers.nameEn,
      prefix: centers.codePrefix,
      firstNumber: cardBatches.firstNumber,
      lastNumber: cardBatches.lastNumber,
      count: cardBatches.count,
      note: cardBatches.note,
      createdAt: cardBatches.createdAt,
      createdByName: user.name,
      blank: sql<number>`coalesce(${counts.blank}, 0)`.mapWith(Number),
      active: sql<number>`coalesce(${counts.active}, 0)`.mapWith(Number),
      retired: sql<number>`coalesce(${counts.retired}, 0)`.mapWith(Number),
    })
    .from(cardBatches)
    .innerJoin(centers, eq(centers.id, cardBatches.centerId))
    .leftJoin(user, eq(user.id, cardBatches.createdBy))
    .leftJoin(counts, eq(counts.batchId, cardBatches.id))
    .where(centerFilter(cardBatches.centerId, scope))
    .orderBy(desc(cardBatches.createdAt), desc(cardBatches.firstNumber));

  return rows.map(({ prefix, firstNumber, lastNumber, ...row }) => ({
    ...row,
    firstCode: formatStudentCode(prefix, firstNumber),
    lastCode: formatStudentCode(prefix, lastNumber),
  }));
}

/** The scope's cards by state; `blank` is what's left to hand out, so you know when to reorder. */
export async function branchCardSummary(db: Db, actor: Actor, scope: CenterScope): Promise<CardSummary> {
  requireCardManager(actor);
  const [row] = await db
    .select({ blank: stateCount("blank"), active: stateCount("active"), retired: stateCount("retired") })
    .from(studentCards)
    .where(centerFilter(studentCards.centerId, scope));
  return { blank: row?.blank ?? 0, active: row?.active ?? 0, retired: row?.retired ?? 0 };
}

/**
 * Separators between the numbers in `centers.phones`: slash, comma, Arabic comma (U+060C),
 * semicolon, Arabic semicolon (U+061B) and newlines. The Arabic marks are built from their
 * code points so no Arabic text lives outside the dictionaries.
 */
const PHONE_SEPARATORS = new RegExp(`[/,;\r\n${String.fromCharCode(0x060c, 0x061b)}]`);

/** The first number in a branch's phones with 8-15 digits, as digits only; null if none. */
export function firstBranchPhone(phones: string | null): string | null {
  if (!phones) return null;
  for (const piece of phones.split(PHONE_SEPARATORS)) {
    const digits = toWesternDigits(piece).replace(/\D/g, "");
    if (digits.length >= 8 && digits.length <= 15) return digits;
  }
  return null;
}

/** What the browser needs to build a batch's print files; another branch's batch is not found. */
export async function getBatchPrintData(
  db: Db,
  actor: Actor,
  scope: CenterScope,
  batchId: string,
): Promise<BatchPrintData> {
  requireCardManager(actor);
  if (!isUuid(batchId)) throw new NotFoundError();
  const [row] = await db
    .select({
      prefix: centers.codePrefix,
      firstNumber: cardBatches.firstNumber,
      lastNumber: cardBatches.lastNumber,
      branchName: centers.name,
      branchNameEn: centers.nameEn,
      phones: centers.phones,
    })
    .from(cardBatches)
    .innerJoin(centers, eq(centers.id, cardBatches.centerId))
    .where(and(eq(cardBatches.id, batchId), centerFilter(cardBatches.centerId, scope)));
  if (!row) throw new NotFoundError();
  const { phones, ...data } = row;
  return { ...data, branchPhone: firstBranchPhone(phones) };
}

/** The branch's letter(s); a missing branch is not found. */
export async function branchPrefix(ex: Executor, centerId: string): Promise<string> {
  const [center] = await ex.select({ prefix: centers.codePrefix }).from(centers).where(eq(centers.id, centerId));
  if (!center) throw new NotFoundError();
  return center.prefix;
}

export type ScannedCode =
  | { kind: "invalid" }
  | { kind: "otherBranch" }
  | { kind: "ours"; prefix: string; number: number; code: string };

/**
 * A scanned or typed code read against one branch: not a code, another branch's letter
 * (told by the letter alone, so no other branch's cards are read), or this branch's code
 * in its stored form (`M-000123`). Whether the card exists is the caller's question.
 */
export async function readScannedCode(ex: Executor, centerId: string, raw: unknown): Promise<ScannedCode> {
  const parsed = typeof raw === "string" ? parseScannedCode(raw) : null;
  if (!parsed) return { kind: "invalid" };
  const prefix = await branchPrefix(ex, centerId);
  if (parsed.prefix !== prefix) return { kind: "otherBranch" };
  return { kind: "ours", prefix, number: parsed.number, code: formatStudentCode(prefix, parsed.number) };
}

/**
 * What a scanned or typed code is, in the scope's one branch. Another branch's letter is
 * only `otherBranch`: its cards are never read. A student hidden by a clean-up reads as a
 * term-retired card with no name, like an erased one.
 */
export async function lookupCard(db: Db, actor: Actor, scope: CenterScope, raw: unknown): Promise<CardLookup> {
  if (!canAny(actor, ["students.view", "students.add"])) throw new ForbiddenError();
  const centerId = requireWriteCenter(scope);
  const scanned = await readScannedCode(db, centerId, raw);
  if (scanned.kind !== "ours") return scanned;
  const { code } = scanned;

  const [card] = await db
    .select({
      status: studentCards.status,
      retiredReason: studentCards.retiredReason,
      studentId: students.id,
      studentName: students.fullName,
      studentCode: students.code,
      deletedAt: students.deletedAt,
      cleanupId: students.cleanupId,
      currentCode: sql<string | null>`(
        select c.code from ${studentCards} c
        where c.student_id = ${students.id} and c.center_id = ${students.centerId} and c.status = 'active'
        limit 1
      )`,
    })
    .from(studentCards)
    .leftJoin(
      students,
      and(eq(students.id, studentCards.studentId), eq(students.centerId, studentCards.centerId)),
    )
    .where(and(eq(studentCards.code, code), eq(studentCards.centerId, centerId)));
  if (!card) return { kind: "unknown" };
  if (card.status === "blank") return { kind: "blank", code };

  const noStudent = { studentId: null, studentName: null, currentCode: null };
  // Hidden by a clean-up: the student is invisible here, so the card reads as the clean-up retired it.
  if (card.cleanupId !== null) return { kind: "retired", code, reason: "term", ...noStudent };
  // The student was erased (the card's link was nulled): say why the card stopped working, not whose it was.
  if (card.studentId === null) {
    return { kind: "retired", code, reason: card.retiredReason ?? "term", ...noStudent };
  }
  if (card.status === "active") {
    return {
      kind: "active",
      code,
      studentId: card.studentId,
      studentName: card.studentName!,
      studentCode: card.studentCode!,
      deleted: card.deletedAt !== null,
    };
  }
  return {
    kind: "retired",
    code,
    reason: card.retiredReason ?? "term",
    studentId: card.studentId,
    studentName: card.studentName,
    currentCode: card.currentCode,
  };
}
