import { and, desc, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { cardBatches, centers, codePrefixes, studentCards, students, user } from "@/db/schema";
import type { Db, Executor } from "@/db/types";
import { parseWholeNumber } from "@/lib/digits";
import { AppError, ForbiddenError, NotFoundError, ValidationError } from "@/lib/errors";
import { canAny, canManageCards, requirePermission } from "@/lib/permissions";
import { localizePath } from "@/i18n/config";
import { splitBranchPhones } from "@/lib/phone";
import { siteUrl } from "@/lib/site-url";
import { MAX_CODE_NUMBER, formatStudentCode, parseScannedCode } from "@/lib/student-code";
import { recordActivity } from "../activity";
import type { Actor } from "../actor";
import { translateDbError } from "../db-errors";
import { assertInScope, centerFilter, isUuid, requireWriteCenter, type CenterScope } from "../scope";
import { parseInput } from "../validate";
import { notHiddenStudent } from "./visible";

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
  /** The first phone, for the back's lost-card line; null when the branch has none. */
  branchPhone: string | null;
  /** Every phone, in order, at most `CARD_PHONES_MAX`, for the front's band. */
  branchPhones: string[];
  /** The address under the phones; null when the branch has none. */
  branchAddress: string | null;
  /** What the back's QRs open: the sign-in page and the links page, on the site's own origin. */
  loginUrl: string;
  linksUrl: string;
};

/** The most phones the front's band shows. */
export const CARD_PHONES_MAX = 4;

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

/** The first number in a branch's phones (8-15 digits), as digits only; null if none. */
export function firstBranchPhone(phones: string | null): string | null {
  return splitBranchPhones(phones)[0]?.digits ?? null;
}

/** Every number in a branch's phones (8-15 digits), in order, as digits only, at most four. */
export function branchPhones(phones: string | null): string[] {
  return splitBranchPhones(phones)
    .slice(0, CARD_PHONES_MAX)
    .map((p) => p.digits);
}

/**
 * The site's address isn't set for production (`SITE_URL` missing, or a local one): the
 * cards would print QRs that open the developer's own computer. Nothing is printed.
 */
export class SiteUrlNotSetError extends AppError {
  constructor() {
    super({ code: "siteUrlNotSet" });
  }
}

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

/**
 * The back's two QR targets, always in Arabic: the printed card is. In production the
 * origin must be set and must not be a local one (`SiteUrlNotSetError`); in development
 * and tests the default `http://localhost:3000` is fine.
 */
export function cardUrls(): { loginUrl: string; linksUrl: string } {
  const origin = siteUrl();
  if (process.env.NODE_ENV === "production" && (!process.env.SITE_URL || LOCAL_HOSTS.has(origin.hostname))) {
    throw new SiteUrlNotSetError();
  }
  return {
    loginUrl: new URL(localizePath("ar", "/login"), origin).href,
    linksUrl: new URL(localizePath("ar", "/links"), origin).href,
  };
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
      address: centers.address,
    })
    .from(cardBatches)
    .innerJoin(centers, eq(centers.id, cardBatches.centerId))
    .where(and(eq(cardBatches.id, batchId), centerFilter(cardBatches.centerId, scope)));
  if (!row) throw new NotFoundError();
  return withBranchContact(row);
}

/**
 * Print data with the branch's contact details as the card prints them: its phones (the
 * first one alone for the back; null or empty when none are set), its address (null when
 * blank), and the URLs of the back's QRs.
 */
function withBranchContact<T extends { phones: string | null; address: string | null }>({
  phones,
  address,
  ...data
}: T): Omit<T, "phones" | "address"> & Pick<BatchPrintData, "branchPhone" | "branchPhones" | "branchAddress" | "loginUrl" | "linksUrl"> {
  return {
    ...data,
    branchPhone: firstBranchPhone(phones),
    branchPhones: branchPhones(phones),
    branchAddress: address?.trim() || null,
    ...cardUrls(),
  };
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
  return readCardInBranch(db, requireWriteCenter(scope), raw);
}

/**
 * `lookupCard`'s reading of `raw` in the branch `centerId`, with no permission or scope check:
 * callers check and pass their own branch (attendance scans read inside their transaction).
 */
export async function readCardInBranch(db: Executor, centerId: string, raw: unknown): Promise<CardLookup> {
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

// ---- One student's card (spec §6 "Lost card") ----

export type CardError = "invalid" | "cardInUse" | "cardRetired" | "cardNotIssued" | "cardOtherBranch";

/** A refused card, on the form's `code` field. */
export const cardError = (code: CardError) => new ValidationError(code, { code: { code } });

/**
 * The scope's student (not hidden by a clean-up; deleted or not) on `ex`, with its active
 * card, if any. `lock` takes the student row `FOR UPDATE`. Anything else is not found.
 */
async function studentWithCard(ex: Executor, scope: CenterScope, studentId: string, lock: boolean) {
  if (!isUuid(studentId)) throw new NotFoundError();
  const query = ex
    .select({ id: students.id, centerId: students.centerId, code: students.code, deletedAt: students.deletedAt })
    .from(students)
    .where(and(eq(students.id, studentId), centerFilter(students.centerId, scope), notHiddenStudent()));
  const [row] = lock ? await query.for("update") : await query;
  if (!row) throw new NotFoundError();
  assertInScope(scope, row.centerId);
  const { deletedAt, ...s } = row;
  const [card] = await ex
    .select({ id: studentCards.id, code: studentCards.code, number: studentCards.number })
    .from(studentCards)
    .where(
      and(eq(studentCards.studentId, s.id), eq(studentCards.centerId, s.centerId), eq(studentCards.status, "active")),
    );
  return { ...s, deleted: deletedAt !== null, card: card ?? null };
}

/**
 * What a scanned or typed card is in the student's own branch (`students.edit`), for
 * «اربط كارت جديد» before it asks to confirm: `lookupCard`'s answer, read in the branch of a
 * student of the scope (so it works in "All branches" too). The student must be in scope and
 * not hidden by a clean-up; anything else is not found. `assignNewCard` still decides.
 */
export async function lookupCardForStudent(
  db: Db,
  actor: Actor,
  scope: CenterScope,
  studentId: string,
  raw: unknown,
): Promise<CardLookup> {
  requirePermission(actor, "students.edit");
  const s = await studentWithCard(db, scope, studentId, false);
  return readCardInBranch(db, s.centerId, raw);
}

/**
 * What the browser needs to reprint the student's **current** card (`students.edit`): the
 * card's code with its branch's print data. A branch with no phone or no address gives
 * `branchPhone: null` or `branchAddress: null`, as a batch download does. No active card (or
 * no such student in scope) is not found.
 */
export async function getStudentCardPrintData(
  db: Db,
  actor: Actor,
  scope: CenterScope,
  studentId: string,
): Promise<BatchPrintData & { code: string }> {
  requirePermission(actor, "students.edit");
  const s = await studentWithCard(db, scope, studentId, false);
  if (!s.card) throw new NotFoundError();
  const [center] = await db
    .select({
      prefix: centers.codePrefix,
      branchName: centers.name,
      branchNameEn: centers.nameEn,
      phones: centers.phones,
      address: centers.address,
    })
    .from(centers)
    .where(eq(centers.id, s.centerId));
  if (!center) throw new NotFoundError();
  return { ...withBranchContact(center), firstNumber: s.card.number, lastNumber: s.card.number, code: s.card.code };
}

/**
 * Records that the student's current card was reprinted (`students.edit`); nothing else
 * changes. Called by the browser once the file is built, so a failed build records nothing.
 */
export async function reprintRecorded(db: Db, actor: Actor, scope: CenterScope, studentId: string): Promise<void> {
  requirePermission(actor, "students.edit");
  const s = await studentWithCard(db, scope, studentId, false);
  if (!s.card) throw new NotFoundError();
  await recordActivity(db, {
    actor,
    centerId: s.centerId,
    action: "student.card_reprint",
    entity: "student",
    entityId: s.id,
    details: { code: s.card.code },
  });
}

const ASSIGN_DB_ERRORS = {
  // The locks make this unreachable; it is the backstop for two desks at once.
  student_cards_one_active: { code: "cardInUse", field: "code" },
} as const;

/**
 * A lost card (`students.edit`): the scanned blank card of the student's branch becomes the
 * student's card, in one transaction. The student is locked, then the new card (`FOR
 * UPDATE`, so two desks can't hand out one card), then the current card, which is retired
 * as `lost` (it keeps its student, so a scan says whose it was and which card replaced it).
 * The student's ID never changes. Refused: `invalid`, `cardNotIssued`, `cardOtherBranch`,
 * `cardInUse` (any active card, the student's own included) and `cardRetired`. A deleted
 * student is not found: restore it first. Records `student.card_replace` with `{ from, to }`.
 */
export async function assignNewCard(
  db: Db,
  actor: Actor,
  scope: CenterScope,
  studentId: string,
  raw: unknown,
): Promise<{ from: string | null; to: string }> {
  requirePermission(actor, "students.edit");
  try {
    return await db.transaction(async (tx) => {
      const s = await studentWithCard(tx, scope, studentId, true);
      // A deleted student keeps its card (it still scans, as deleted) but gets no new one.
      if (s.deleted) throw new NotFoundError();
      const scanned = await readScannedCode(tx, s.centerId, raw);
      if (scanned.kind === "invalid") throw cardError("invalid");
      // Told by the letter alone: nothing about another branch's cards is read.
      if (scanned.kind === "otherBranch") throw cardError("cardOtherBranch");
      const [card] = await tx
        .select({ id: studentCards.id, status: studentCards.status })
        .from(studentCards)
        .where(and(eq(studentCards.centerId, s.centerId), eq(studentCards.number, scanned.number)))
        .for("update");
      if (!card) throw cardError("cardNotIssued");
      if (card.status === "active") throw cardError("cardInUse");
      if (card.status === "retired") throw cardError("cardRetired");

      let from: string | null = null;
      if (s.card) {
        const [old] = await tx
          .update(studentCards)
          .set({ status: "retired", retiredReason: "lost", retiredAt: sql`now()` })
          .where(and(eq(studentCards.id, s.card.id), eq(studentCards.status, "active")))
          .returning({ code: studentCards.code });
        from = old?.code ?? null;
      }
      const [activated] = await tx
        .update(studentCards)
        .set({ status: "active", studentId: s.id, assignedAt: sql`now()` })
        .where(and(eq(studentCards.id, card.id), eq(studentCards.status, "blank")))
        .returning({ id: studentCards.id });
      if (!activated) throw cardError("cardInUse");

      await recordActivity(tx, {
        actor,
        centerId: s.centerId,
        action: "student.card_replace",
        entity: "student",
        entityId: s.id,
        details: { from, to: scanned.code },
      });
      return { from, to: scanned.code };
    });
  } catch (err) {
    return translateDbError(err, ASSIGN_DB_ERRORS);
  }
}
