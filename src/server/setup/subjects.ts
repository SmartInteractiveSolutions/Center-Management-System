import { asc, eq } from "drizzle-orm";
import { z } from "zod";
import { centers, subjects } from "@/db/schema";
import type { Db } from "@/db/types";
import { ForbiddenError } from "@/lib/errors";
import { canAny, requirePermission } from "@/lib/permissions";
import type { Actor } from "../actor";
import { centerFilter, type CenterScope } from "../scope";
import { parseInput } from "../validate";
import { NAME_MAX, createNamed, deleteNamed, nameFields, updateNamed } from "./named-items";

export type SubjectRow = {
  id: string;
  centerId: string;
  centerName: string;
  centerNameEn: string | null;
  name: string;
  nameEn: string | null;
};

const schema = z.object(nameFields);

const parse = (input: unknown) => parseInput(schema, input, { maxLengths: NAME_MAX });

const CONFIG = {
  table: subjects,
  entity: "subject",
  area: "levels",
  errors: {
    subjects_center_name_unique: { code: "duplicateName", field: "name" },
    subjects_name_check: { code: "required", field: "name" },
    subjects_name_en_check: { code: "required", field: "nameEn" },
    groups_subject_fk: { code: "subjectInUse" },
    teacher_subjects_subject_fk: { code: "subjectInUse" },
  },
} as const;

/** The subjects in scope, by branch name, then name. The teacher form lists them too (R6). */
export async function listSubjects(db: Db, actor: Actor, scope: CenterScope): Promise<SubjectRow[]> {
  if (!canAny(actor, ["levels.view", "teachers.view"])) throw new ForbiddenError();
  return db
    .select({
      id: subjects.id,
      centerId: subjects.centerId,
      centerName: centers.name,
      centerNameEn: centers.nameEn,
      name: subjects.name,
      nameEn: subjects.nameEn,
    })
    .from(subjects)
    .innerJoin(centers, eq(centers.id, subjects.centerId))
    .where(centerFilter(subjects.centerId, scope))
    .orderBy(asc(centers.name), asc(subjects.name));
}

export async function createSubject(db: Db, actor: Actor, scope: CenterScope, input: unknown): Promise<{ id: string }> {
  requirePermission(actor, "levels.add");
  return createNamed(db, actor, scope, CONFIG, parse(input));
}

export async function updateSubject(db: Db, actor: Actor, scope: CenterScope, id: string, input: unknown): Promise<void> {
  requirePermission(actor, "levels.edit");
  return updateNamed(db, actor, scope, CONFIG, id, parse(input));
}

export async function deleteSubject(db: Db, actor: Actor, scope: CenterScope, id: string): Promise<void> {
  return deleteNamed(db, actor, scope, CONFIG, id);
}
