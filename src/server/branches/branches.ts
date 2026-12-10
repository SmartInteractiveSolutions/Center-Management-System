import { and, asc, eq, isNull } from "drizzle-orm";
import { z } from "zod";
import { centers, codePrefixes } from "@/db/schema";
import type { Db, Executor } from "@/db/types";
import { ForbiddenError, NotFoundError, ValidationError } from "@/lib/errors";
import { isMapUrl } from "@/lib/map-url";
import { canManageBranches } from "@/lib/roles";
import { recordActivity } from "../activity";
import type { Actor } from "../actor";
import { translateDbError } from "../db-errors";
import { isUuid } from "../scope";
import { parseInput } from "../validate";

export type BranchRow = {
  id: string;
  name: string;
  nameEn: string | null;
  code: string;
  codePrefix: string;
  address: string | null;
  addressEn: string | null;
  mapUrl: string | null;
  phones: string | null;
  active: boolean;
};

const MAX = { name: 80, nameEn: 80, address: 200, addressEn: 200, phones: 100 } as const;

/** Optional trimmed text: blank or missing becomes null. */
const optional = (max: number) =>
  z
    .string("invalid")
    .trim()
    .max(max, "tooLong")
    .optional()
    .nullable()
    .transform((v) => (v ? v : null));

const editable = {
  name: z.string("required").trim().min(1, "required").max(MAX.name, "tooLong"),
  nameEn: optional(MAX.nameEn),
  address: optional(MAX.address),
  addressEn: optional(MAX.addressEn),
  phones: optional(MAX.phones),
  mapUrl: z
    .string("invalid")
    .trim()
    .optional()
    .nullable()
    .transform((v) => (v ? v : null))
    .refine((v) => v === null || isMapUrl(v), "mapUrl"),
};

const updateSchema = z.object(editable);

const createSchema = z.object({
  ...editable,
  code: z
    .string("required")
    .trim()
    .toLowerCase()
    .regex(/^[a-z][a-z0-9-]{1,29}$/, "codeFormat"),
  codePrefix: z
    .string("required")
    .trim()
    .toUpperCase()
    .regex(/^[A-Z]{1,3}$/, "prefixFormat"),
});

function assertCanManage(actor: Actor): void {
  if (!canManageBranches(actor)) throw new ForbiddenError();
}

async function assertLive(ex: Executor, id: string): Promise<void> {
  if (!isUuid(id)) throw new NotFoundError();
  const [row] = await ex
    .select({ id: centers.id })
    .from(centers)
    .where(and(eq(centers.id, id), isNull(centers.deletedAt)));
  if (!row) throw new NotFoundError();
}

/**
 * Puts a new branch's letter on the permanent list (spec §3). A letter already there, even
 * from an erased branch, is refused, so no student ID is ever issued twice. Run inside the
 * branch's transaction, after the centers insert: a letter an existing branch still holds
 * (deleted or not) fails there first, as `prefixTaken`.
 */
async function claimPrefix(ex: Executor, prefix: string, centerId: string): Promise<void> {
  const claimed = await ex
    .insert(codePrefixes)
    .values({ prefix, centerId })
    .onConflictDoNothing()
    .returning({ prefix: codePrefixes.prefix });
  if (claimed.length === 0) {
    throw new ValidationError("prefixUsed", { codePrefix: { code: "prefixUsed" } });
  }
}

/** Every non-deleted branch, active or not, by name. */
export async function listBranches(db: Db, actor: Actor): Promise<BranchRow[]> {
  assertCanManage(actor);
  return db
    .select({
      id: centers.id,
      name: centers.name,
      nameEn: centers.nameEn,
      code: centers.code,
      codePrefix: centers.codePrefix,
      address: centers.address,
      addressEn: centers.addressEn,
      mapUrl: centers.mapUrl,
      phones: centers.phones,
      active: centers.active,
    })
    .from(centers)
    .where(isNull(centers.deletedAt))
    .orderBy(asc(centers.name));
}

export async function createBranch(db: Db, actor: Actor, input: unknown): Promise<{ id: string }> {
  assertCanManage(actor);
  const data = parseInput(createSchema, input, { maxLengths: MAX });
  try {
    return await db.transaction(async (tx) => {
      const [row] = await tx.insert(centers).values(data).returning({ id: centers.id });
      await claimPrefix(tx, data.codePrefix, row.id);
      await recordActivity(tx, {
        actor,
        centerId: null,
        action: "branch.create",
        entity: "branch",
        entityId: row.id,
        details: { name: data.name, code: data.code },
      });
      return row;
    });
  } catch (err) {
    return translateDbError(err, {
      centers_code_unique: { code: "codeTaken", field: "code" },
      centers_code_prefix_unique: { code: "prefixTaken", field: "codePrefix" },
      centers_code_format_check: { code: "codeFormat", field: "code" },
      centers_code_prefix_format_check: { code: "prefixFormat", field: "codePrefix" },
    });
  }
}

/** Changes name, English name, address, English address, map link and phones; never the code or prefix. */
export async function updateBranch(db: Db, actor: Actor, id: string, input: unknown): Promise<void> {
  assertCanManage(actor);
  if (!isUuid(id)) throw new NotFoundError();
  const data = parseInput(updateSchema, input, { maxLengths: MAX });
  await db.transaction(async (tx) => {
    await assertLive(tx, id);
    await tx.update(centers).set(data).where(eq(centers.id, id));
    await recordActivity(tx, {
      actor,
      centerId: id,
      action: "branch.update",
      entity: "branch",
      entityId: id,
      details: { name: data.name },
    });
  });
}

export async function setBranchActive(db: Db, actor: Actor, id: string, active: boolean): Promise<void> {
  assertCanManage(actor);
  if (!isUuid(id)) throw new NotFoundError();
  await db.transaction(async (tx) => {
    await assertLive(tx, id);
    await tx.update(centers).set({ active }).where(eq(centers.id, id));
    await recordActivity(tx, {
      actor,
      centerId: id,
      action: active ? "branch.activate" : "branch.deactivate",
      entity: "branch",
      entityId: id,
    });
  });
}
