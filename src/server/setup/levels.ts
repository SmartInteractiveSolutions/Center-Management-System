import { asc, eq } from "drizzle-orm";
import { z } from "zod";
import { centers, levels } from "@/db/schema";
import type { Db } from "@/db/types";
import { parseWholeNumber } from "@/lib/digits";
import { requirePermission } from "@/lib/permissions";
import type { Actor } from "../actor";
import { centerFilter, type CenterScope } from "../scope";
import { parseInput } from "../validate";
import { NAME_MAX, createNamed, deleteNamed, nameFields, updateNamed } from "./named-items";

export type LevelRow = {
  id: string;
  centerId: string;
  centerName: string;
  centerNameEn: string | null;
  name: string;
  nameEn: string | null;
  sortOrder: number;
};

const sortOrder = z
  .union([z.string(), z.number()], "invalidNumber")
  .optional()
  .nullable()
  .transform((v, ctx) => {
    if (v === undefined || v === null || (typeof v === "string" && v.trim() === "")) return 0;
    const n = typeof v === "number" ? v : parseWholeNumber(v);
    if (n === null || !Number.isInteger(n) || n < 0 || n > 999) {
      ctx.addIssue({ code: "custom", message: "invalidNumber" });
      return z.NEVER;
    }
    return n;
  });

const schema = z.object({ ...nameFields, sortOrder });

const parse = (input: unknown) => parseInput(schema, input, { maxLengths: NAME_MAX });

const CONFIG = {
  table: levels,
  entity: "level",
  area: "levels",
  errors: {
    levels_center_name_unique: { code: "duplicateName", field: "name" },
    levels_name_check: { code: "required", field: "name" },
    levels_name_en_check: { code: "required", field: "nameEn" },
    groups_level_fk: { code: "levelInUse" },
    students_level_fk: { code: "levelInUse" },
  },
} as const;

/** The levels in scope, by branch name, then sort order, then name. */
export async function listLevels(db: Db, actor: Actor, scope: CenterScope): Promise<LevelRow[]> {
  requirePermission(actor, "levels.view");
  return db
    .select({
      id: levels.id,
      centerId: levels.centerId,
      centerName: centers.name,
      centerNameEn: centers.nameEn,
      name: levels.name,
      nameEn: levels.nameEn,
      sortOrder: levels.sortOrder,
    })
    .from(levels)
    .innerJoin(centers, eq(centers.id, levels.centerId))
    .where(centerFilter(levels.centerId, scope))
    .orderBy(asc(centers.name), asc(levels.sortOrder), asc(levels.name));
}

export async function createLevel(db: Db, actor: Actor, scope: CenterScope, input: unknown): Promise<{ id: string }> {
  requirePermission(actor, "levels.add");
  return createNamed(db, actor, scope, CONFIG, parse(input));
}

export async function updateLevel(db: Db, actor: Actor, scope: CenterScope, id: string, input: unknown): Promise<void> {
  requirePermission(actor, "levels.edit");
  return updateNamed(db, actor, scope, CONFIG, id, parse(input));
}

export async function deleteLevel(db: Db, actor: Actor, scope: CenterScope, id: string): Promise<void> {
  return deleteNamed(db, actor, scope, CONFIG, id);
}
