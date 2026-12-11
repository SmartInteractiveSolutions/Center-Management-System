import { and, asc, eq, ne, or, sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import { centers, parents, students, user } from "@/db/schema";
import type { Db, Executor } from "@/db/types";
import { ForbiddenError, NotFoundError, ValidationError, type ErrorPayload } from "@/lib/errors";
import { normalizeParentPhone } from "@/lib/parent-phone";
import { canAny, requirePermission } from "@/lib/permissions";
import { DEACTIVATED_REASON } from "../accounts";
import { recordActivity } from "../activity";
import type { Actor } from "../actor";
import { translateDbError } from "../db-errors";
import { assertInScope, centerFilter, isUuid, requireWriteCenter, type CenterScope } from "../scope";
import { parseInput } from "../validate";
import { banDeletedParentLogin } from "./login-bans";
import { nameMatches, phoneMatches } from "./name-search";
import { notHiddenStudent, visibleParent, visibleStudent } from "./visible";

// Parents (spec §6): one record per family per branch, found by phone. Phones are stored as
// digits only and are unique among the branch's visible parents.

export const PARENT_NAME_MAX = 80;
/** The most rows the Students and Parents lists show; past it the page says to search or filter. */
export const LIST_LIMIT = 200;

/** One page of a list: at most `LIST_LIMIT` rows; `truncated` when more matched. */
export type ListPage<T> = { rows: T[]; truncated: boolean };

/** Rows fetched with `.limit(LIST_LIMIT + 1)` as a page: the extra row only says there were more. */
export function toListPage<T>(rows: T[]): ListPage<T> {
  return rows.length > LIST_LIMIT ? { rows: rows.slice(0, LIST_LIMIT), truncated: true } : { rows, truncated: false };
}

/**
 * A student's or parent's login. `banned`: it can't sign in; `deactivated`: staff turned it
 * off (the rest of the bans follow the record: an inactive or deleted student, and so on).
 */
export type LoginSummary = { userId: string; username: string; banned: boolean; deactivated: boolean };

/** The summary of a joined user row, or null when there is no login. */
export function loginSummary(row: {
  id: string | null;
  username: string | null;
  banned: boolean | null;
  banReason: string | null;
}): LoginSummary | null {
  if (!row.id || !row.username) return null;
  const banned = row.banned === true;
  return { userId: row.id, username: row.username, banned, deactivated: banned && row.banReason === DEACTIVATED_REASON };
}

export type ParentRow = {
  id: string;
  centerId: string;
  centerName: string;
  centerNameEn: string | null;
  name: string;
  phone: string;
  phone2: string | null;
  /** Visible students (not deleted, not hidden). */
  studentCount: number;
};

export type ParentDetail = {
  id: string;
  centerId: string;
  centerName: string;
  centerNameEn: string | null;
  name: string;
  phone: string;
  phone2: string | null;
  /** Every child not hidden by a clean-up; soft-deleted ones are marked. */
  children: { id: string; fullName: string; code: string; status: "active" | "inactive"; deleted: boolean }[];
  login: LoginSummary | null;
};

export type FoundParent = { id: string; name: string; children: { id: string; fullName: string }[] };

/** `raw` as stored (digits only; `+20 10…`, Arabic digits and dashes accepted), or a `phoneDigitsRange` issue. */
function phoneDigits(raw: string, ctx: z.RefinementCtx): string {
  const p = normalizeParentPhone(raw);
  if (!p) {
    ctx.addIssue({ code: "custom", message: "phoneDigitsRange" });
    return z.NEVER;
  }
  return p.digits;
}

/** A required phone: empty is `required`, anything not 8-15 digits is `phoneDigitsRange`. */
export const requiredPhone = z
  .string("required")
  .trim()
  .min(1, "required")
  .transform((v, ctx) => phoneDigits(v, ctx));

/** An optional phone: empty is null. */
export const optionalPhone = z
  .string("phoneDigitsRange")
  .trim()
  .optional()
  .nullable()
  .transform((v, ctx) => (v ? phoneDigits(v, ctx) : null));

const parentSchema = z.object({
  name: z.string("required").trim().min(1, "required").max(PARENT_NAME_MAX, "tooLong"),
  phone: requiredPhone,
  phone2: optionalPhone,
});

type ParentData = z.output<typeof parentSchema>;

/** The parent half of a student form: link a found family, or create a new one. */
export type ParentChoice = { mode: "link"; parentId: string } | ({ mode: "new" } & ParentData);

/** Form field names for a `ParentChoice`'s errors, as `registerInputFromForm` reads them. */
const CHOICE_FIELDS: Record<string, string> = {
  parentId: "parentId",
  name: "parentName",
  phone: "parentPhone",
  phone2: "parentPhone2",
};

/**
 * Parses `{ mode: "link", parentId }` or `{ mode: "new", name, phone, phone2? }`. Field
 * errors are keyed by the form's names (`parentName`, `parentPhone`, …).
 */
export function parseParentChoice(raw: unknown): ParentChoice {
  const mode = typeof raw === "object" && raw !== null ? (raw as { mode?: unknown }).mode : undefined;
  if (mode === "link") {
    const id = (raw as { parentId?: unknown }).parentId;
    if (typeof id !== "string" || id === "") {
      throw new ValidationError("invalid", { parentId: { code: "required" } });
    }
    return { mode, parentId: id };
  }
  if (mode !== "new") throw new ValidationError("invalid", { parentMode: { code: "required" } });
  try {
    return { mode, ...parseInput(parentSchema, raw, { maxLengths: { name: PARENT_NAME_MAX } }) };
  } catch (err) {
    if (!(err instanceof ValidationError)) throw err;
    const renamed: Record<string, ErrorPayload> = {};
    for (const [k, v] of Object.entries(err.fieldErrors ?? {})) renamed[CHOICE_FIELDS[k] ?? k] = v;
    throw new ValidationError("invalid", renamed);
  }
}

/**
 * `parentPhoneTaken`, carrying the family's id when known so the form can offer to link it;
 * also on `field` when the error belongs to a form field.
 */
export function phoneTaken(parentId: string | null, field?: string): ValidationError {
  const payload: ErrorPayload = parentId
    ? { code: "parentPhoneTaken", params: { parentId } }
    : { code: "parentPhoneTaken" };
  return new ValidationError(payload, field ? { [field]: payload } : undefined);
}

/** The race the pre-check can't see: two desks adding one phone at once hit the unique index. */
export const PARENT_DB_ERRORS = (field: string) =>
  ({ parents_center_phone_unique: { code: "parentPhoneTaken", field } }) as const;

/** The visible parent of `centerId` holding `phone`, other than `exceptId`; null when free. */
export async function phoneOwner(
  ex: Executor,
  centerId: string,
  phone: string,
  exceptId?: string,
): Promise<string | null> {
  const [row] = await ex
    .select({ id: parents.id })
    .from(parents)
    .where(
      and(
        eq(parents.centerId, centerId),
        eq(parents.phone, phone),
        visibleParent(),
        exceptId ? ne(parents.id, exceptId) : undefined,
      ),
    );
  return row?.id ?? null;
}

/** Inserts a family after checking its phone is free (refused on `field`), and records `parent.create`. */
async function insertParent(ex: Executor, actor: Actor, centerId: string, data: ParentData, field: string) {
  const owner = await phoneOwner(ex, centerId, data.phone);
  if (owner) throw phoneTaken(owner, field);
  const [row] = await ex
    .insert(parents)
    .values({ centerId, name: data.name, phone: data.phone, phone2: data.phone2 })
    .returning({ id: parents.id });
  await recordActivity(ex, {
    actor,
    centerId,
    action: "parent.create",
    entity: "parent",
    entityId: row.id,
    details: { name: data.name },
  });
  return row.id;
}

/**
 * The parent id a student form picked, inside the caller's transaction: a linked family must
 * be a visible parent of `centerId` (else not found) and is share-locked so it can't be
 * deleted meanwhile; `keepId` (the student's current parent) is accepted as is. A new family
 * is created (`parentPhoneTaken` on `parentPhone` when the phone is a visible parent's).
 * Creating a family here needs no `parents.add`: it is part of the student's form (spec §9).
 */
export async function resolveParentChoice(
  ex: Executor,
  actor: Actor,
  centerId: string,
  choice: ParentChoice,
  keepId?: string,
): Promise<string> {
  if (choice.mode === "new") return insertParent(ex, actor, centerId, choice, "parentPhone");
  if (choice.parentId === keepId) return keepId;
  if (!isUuid(choice.parentId)) throw new NotFoundError();
  const [row] = await ex
    .select({ id: parents.id })
    .from(parents)
    .where(and(eq(parents.id, choice.parentId), eq(parents.centerId, centerId), visibleParent()))
    .for("share");
  if (!row) throw new NotFoundError();
  return row.id;
}

/** The family holding `raw` (any accepted phone form) in the scope's one branch, with its visible children. */
export async function findParentByPhone(
  db: Db,
  actor: Actor,
  scope: CenterScope,
  raw: unknown,
): Promise<FoundParent | null> {
  if (!canAny(actor, ["students.add", "parents.view"])) throw new ForbiddenError();
  const centerId = requireWriteCenter(scope);
  const phone = typeof raw === "string" ? normalizeParentPhone(raw) : null;
  if (!phone) return null;
  const [parent] = await db
    .select({ id: parents.id, name: parents.name })
    .from(parents)
    .where(and(eq(parents.centerId, centerId), eq(parents.phone, phone.digits), visibleParent()));
  if (!parent) return null;
  const children = await db
    .select({ id: students.id, fullName: students.fullName })
    .from(students)
    .where(and(eq(students.parentId, parent.id), eq(students.centerId, centerId), visibleStudent()))
    .orderBy(asc(students.fullName), asc(students.id));
  return { ...parent, children };
}

/** Visible students of the parent row in the outer query. */
const studentCount = sql<number>`(
  select count(*) from ${students}
  where ${students.parentId} = ${parents.id} and ${students.centerId} = ${parents.centerId}
    and ${students.deletedAt} is null and ${students.cleanupId} is null
)`.mapWith(Number);

/**
 * The scope's visible parents by name, at most 200 (`truncated` when more matched); `q`
 * matches the name or a phone.
 */
export async function listParents(
  db: Db,
  actor: Actor,
  scope: CenterScope,
  filter: { q?: string; withoutStudents?: boolean } = {},
): Promise<ListPage<ParentRow>> {
  requirePermission(actor, "parents.view");
  const conds: (SQL | undefined)[] = [centerFilter(parents.centerId, scope), visibleParent()];
  if (filter.withoutStudents) conds.push(sql`${studentCount} = 0`);
  const q = filter.q?.trim();
  if (q) {
    const matches = [nameMatches(parents.name, q), phoneMatches([parents.phone, parents.phone2], q)].filter(
      (m): m is SQL => m !== null,
    );
    conds.push(matches.length ? or(...matches) : sql`false`);
  }
  const rows = await db
    .select({
      id: parents.id,
      centerId: parents.centerId,
      centerName: centers.name,
      centerNameEn: centers.nameEn,
      name: parents.name,
      phone: parents.phone,
      phone2: parents.phone2,
      studentCount,
    })
    .from(parents)
    .innerJoin(centers, eq(centers.id, parents.centerId))
    .where(and(...conds))
    .orderBy(asc(parents.name), asc(parents.id))
    .limit(LIST_LIMIT + 1);
  return toListPage(rows);
}

/** One visible parent of the scope with its children and login; anything else is not found. */
export async function getParent(db: Db, actor: Actor, scope: CenterScope, id: string): Promise<ParentDetail> {
  requirePermission(actor, "parents.view");
  if (!isUuid(id)) throw new NotFoundError();
  const [row] = await db
    .select({
      id: parents.id,
      centerId: parents.centerId,
      centerName: centers.name,
      centerNameEn: centers.nameEn,
      name: parents.name,
      phone: parents.phone,
      phone2: parents.phone2,
      userId: user.id,
      username: user.username,
      banned: user.banned,
      banReason: user.banReason,
    })
    .from(parents)
    .innerJoin(centers, eq(centers.id, parents.centerId))
    .leftJoin(user, eq(user.id, parents.userId))
    .where(and(eq(parents.id, id), centerFilter(parents.centerId, scope), visibleParent()));
  if (!row) throw new NotFoundError();
  assertInScope(scope, row.centerId);
  const children = await db
    .select({
      id: students.id,
      fullName: students.fullName,
      code: students.code,
      status: students.status,
      deletedAt: students.deletedAt,
    })
    .from(students)
    .where(and(eq(students.parentId, row.id), eq(students.centerId, row.centerId), notHiddenStudent()))
    .orderBy(asc(students.fullName), asc(students.id));
  const { userId, username, banned, banReason, ...parent } = row;
  return {
    ...parent,
    children: children.map(({ deletedAt, ...c }) => ({ ...c, deleted: deletedAt !== null })),
    login: loginSummary({ id: userId, username, banned, banReason }),
  };
}

/** A family on its own, outside registration: `parents.add`, in the scope's one branch. */
export async function createParent(db: Db, actor: Actor, scope: CenterScope, input: unknown): Promise<{ id: string }> {
  requirePermission(actor, "parents.add");
  const centerId = requireWriteCenter(scope);
  const data = parseInput(parentSchema, input, { maxLengths: { name: PARENT_NAME_MAX } });
  try {
    return await db.transaction(async (tx) => ({ id: await insertParent(tx, actor, centerId, data, "phone") }));
  } catch (err) {
    return translateDbError(err, PARENT_DB_ERRORS("phone"));
  }
}

/** Locks a visible parent of the scope `FOR UPDATE`; anything else is not found. */
async function lockParent(ex: Executor, scope: CenterScope, id: string) {
  if (!isUuid(id)) throw new NotFoundError();
  const [row] = await ex
    .select()
    .from(parents)
    .where(and(eq(parents.id, id), centerFilter(parents.centerId, scope), visibleParent()))
    .for("update");
  if (!row) throw new NotFoundError();
  assertInScope(scope, row.centerId);
  return row;
}

/**
 * Name and phones of one family, so every sibling sees the change. A phone held by another
 * visible family is `parentPhoneTaken`. The login's username is not renamed (spec §7).
 */
export async function updateParent(
  db: Db,
  actor: Actor,
  scope: CenterScope,
  id: string,
  input: unknown,
): Promise<void> {
  requirePermission(actor, "parents.edit");
  const data = parseInput(parentSchema, input, { maxLengths: { name: PARENT_NAME_MAX } });
  try {
    await db.transaction(async (tx) => {
      const p = await lockParent(tx, scope, id);
      const owner = await phoneOwner(tx, p.centerId, data.phone, p.id);
      if (owner) throw phoneTaken(owner, "phone");
      await tx
        .update(parents)
        .set({ name: data.name, phone: data.phone, phone2: data.phone2 })
        .where(and(eq(parents.id, p.id), eq(parents.centerId, p.centerId)));
      await recordActivity(tx, {
        actor,
        centerId: p.centerId,
        action: "parent.update",
        entity: "parent",
        entityId: p.id,
        details: { name: data.name },
      });
    });
  } catch (err) {
    return translateDbError(err, PARENT_DB_ERRORS("phone"));
  }
}

/**
 * Soft-deletes a family with no visible student (else `parentHasStudents`) and bans its
 * login. Its phone is free again for a new family.
 */
export async function deleteParent(db: Db, actor: Actor, scope: CenterScope, id: string): Promise<void> {
  requirePermission(actor, "parents.delete");
  await db.transaction(async (tx) => {
    const p = await lockParent(tx, scope, id);
    const [kid] = await tx
      .select({ id: students.id })
      .from(students)
      .where(and(eq(students.parentId, p.id), eq(students.centerId, p.centerId), visibleStudent()))
      .limit(1);
    if (kid) throw new ValidationError("parentHasStudents");
    await tx
      .update(parents)
      .set({ deletedAt: sql`now()` })
      .where(and(eq(parents.id, p.id), eq(parents.centerId, p.centerId)));
    await banDeletedParentLogin(tx, p.userId);
    await recordActivity(tx, {
      actor,
      centerId: p.centerId,
      action: "parent.delete",
      entity: "parent",
      entityId: p.id,
      details: { name: p.name },
    });
  });
}
