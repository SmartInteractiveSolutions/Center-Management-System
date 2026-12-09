import { and, eq } from "drizzle-orm";
import { z } from "zod";
import type { levels, rooms, subjects, teachers } from "@/db/schema";
import type { Db, Executor } from "@/db/types";
import { NotFoundError } from "@/lib/errors";
import { requirePermission, type PermissionArea } from "@/lib/permissions";
import { recordActivity, type ActivityAction } from "../activity";
import type { Actor } from "../actor";
import { translateDbError } from "../db-errors";
import { assertInScope, centerFilter, isUuid, requireWriteCenter, type CenterScope } from "../scope";

/** Tables of branch-owned items with a name (all but rooms also have an English name). */
export type NamedTable = typeof levels | typeof subjects | typeof rooms | typeof teachers;
type DbErrors = Parameters<typeof translateDbError>[1];

export const NAME_MAX = { name: 80, nameEn: 80 } as const;

/** The shared `name` (required) and `nameEn` (optional, blank becomes null) schema fields. */
export const nameFields = {
  name: z.string("required").trim().min(1, "required").max(NAME_MAX.name, "tooLong"),
  nameEn: z
    .string("invalid")
    .trim()
    .max(NAME_MAX.nameEn, "tooLong")
    .optional()
    .nullable()
    .transform((v) => (v ? v : null)),
};

/**
 * Loads one row through the scope and locks it (`FOR UPDATE`); a missing, malformed or
 * out-of-scope id is `NotFoundError`. Write with the returned row's own `centerId`.
 */
export async function loadScoped(ex: Executor, table: NamedTable, scope: CenterScope, id: string) {
  if (!isUuid(id)) throw new NotFoundError();
  const [row] = await ex
    .select({ id: table.id, centerId: table.centerId, name: table.name })
    .from(table)
    .where(and(eq(table.id, id), centerFilter(table.centerId, scope)))
    .for("update");
  if (!row) throw new NotFoundError();
  assertInScope(scope, row.centerId);
  return row;
}

type Config = {
  table: NamedTable;
  /** Entity key; activity actions are `<entity>.create|update|delete`. */
  entity: "level" | "subject" | "room" | "teacher";
  /** The access-table area whose add, edit and delete cells guard the writes. */
  area: Extract<PermissionArea, "levels" | "rooms" | "teachers">;
  errors: DbErrors;
};

const action = (c: Config, verb: "create" | "update" | "delete") => `${c.entity}.${verb}` as ActivityAction;

/** `<area>.add`, write center, insert and log in one transaction; `data` is already validated. */
export async function createNamed(
  db: Db,
  actor: Actor,
  scope: CenterScope,
  c: Config,
  data: { name: string } & Record<string, unknown>,
): Promise<{ id: string }> {
  requirePermission(actor, `${c.area}.add`);
  const centerId = requireWriteCenter(scope);
  try {
    return await db.transaction(async (tx) => {
      const [row] = await tx
        .insert(c.table)
        .values({ ...data, centerId } as typeof c.table.$inferInsert)
        .returning({ id: c.table.id });
      await recordActivity(tx, {
        actor,
        centerId,
        action: action(c, "create"),
        entity: c.entity,
        entityId: row.id,
        details: { name: data.name },
      });
      return row;
    });
  } catch (err) {
    return translateDbError(err, c.errors);
  }
}

/** `<area>.edit`; load through the scope, write using the row's own center, log. */
export async function updateNamed(
  db: Db,
  actor: Actor,
  scope: CenterScope,
  c: Config,
  id: string,
  data: { name: string } & Record<string, unknown>,
): Promise<void> {
  requirePermission(actor, `${c.area}.edit`);
  if (!isUuid(id)) throw new NotFoundError();
  try {
    await db.transaction(async (tx) => {
      const row = await loadScoped(tx, c.table, scope, id);
      await tx
        .update(c.table)
        .set(data)
        .where(and(eq(c.table.id, row.id), eq(c.table.centerId, row.centerId)));
      await recordActivity(tx, {
        actor,
        centerId: row.centerId,
        action: action(c, "update"),
        entity: c.entity,
        entityId: row.id,
        details: { name: data.name },
      });
    });
  } catch (err) {
    return translateDbError(err, c.errors);
  }
}

/** `<area>.delete`; load through the scope, delete using the row's own center, log; a foreign-key block reads as "in use". */
export async function deleteNamed(
  db: Db,
  actor: Actor,
  scope: CenterScope,
  c: Config,
  id: string,
): Promise<void> {
  requirePermission(actor, `${c.area}.delete`);
  if (!isUuid(id)) throw new NotFoundError();
  try {
    await db.transaction(async (tx) => {
      const row = await loadScoped(tx, c.table, scope, id);
      await tx.delete(c.table).where(and(eq(c.table.id, row.id), eq(c.table.centerId, row.centerId)));
      await recordActivity(tx, {
        actor,
        centerId: row.centerId,
        action: action(c, "delete"),
        entity: c.entity,
        entityId: row.id,
        details: { name: row.name },
      });
    });
  } catch (err) {
    return translateDbError(err, c.errors);
  }
}
