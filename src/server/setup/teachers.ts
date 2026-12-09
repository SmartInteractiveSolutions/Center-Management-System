import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import { centers, subjects, teacherPhotos, teacherSubjects, teachers } from "@/db/schema";
import type { Db, Executor } from "@/db/types";
import { NotFoundError, ValidationError } from "@/lib/errors";
import { normalizeEgyptianMobile } from "@/lib/phone";
import { requirePermission } from "@/lib/permissions";
import { recordActivity } from "../activity";
import type { Actor } from "../actor";
import { translateDbError } from "../db-errors";
import { centerFilter, isUuid, requireWriteCenter, type CenterScope } from "../scope";
import { parseInput } from "../validate";
import { NAME_MAX, deleteNamed, loadScoped, nameFields } from "./named-items";
import { checkTeacherPhoto } from "./teacher-photos";

export type TeacherRow = {
  id: string;
  centerId: string;
  centerName: string;
  centerNameEn: string | null;
  name: string;
  nameEn: string | null;
  phone: string | null;
  active: boolean;
  showOnWebsite: boolean;
  hasPhoto: boolean;
  bio: string | null;
  bioEn: string | null;
  subjects: { id: string; name: string; nameEn: string | null }[];
};

export const BIO_MAX = 140;
const MAX_LENGTHS = { ...NAME_MAX, bio: BIO_MAX, bioEn: BIO_MAX } as const;

const bio = z
  .string("invalid")
  .trim()
  .max(BIO_MAX, "tooLong")
  .optional()
  .nullable()
  .transform((v) => (v ? v : null));

const phone = z
  .string("invalidPhone")
  .trim()
  .optional()
  .nullable()
  .transform((v, ctx) => {
    if (!v) return null;
    const normalized = normalizeEgyptianMobile(v);
    if (!normalized) {
      ctx.addIssue({ code: "custom", message: "invalidPhone" });
      return z.NEVER;
    }
    return normalized;
  });

const schema = z.object({
  name: nameFields.name,
  nameEn: nameFields.nameEn,
  phone,
  bio,
  bioEn: bio,
  showOnWebsite: z.boolean("invalid").default(false),
  subjectIds: z
    .array(z.string().refine(isUuid, "notInBranch"), "invalid")
    .default([])
    .transform((ids) => [...new Set(ids)]),
});

type TeacherInput = z.output<typeof schema>;

const parse = (input: unknown): TeacherInput => parseInput(schema, input, { maxLengths: MAX_LENGTHS });

export const TEACHER_ERRORS = {
  teachers_center_name_unique: { code: "duplicateName", field: "name" },
  teachers_name_check: { code: "required", field: "name" },
  teachers_name_en_check: { code: "required", field: "nameEn" },
  teachers_bio_check: { code: "tooLong", field: "bio" },
  groups_teacher_fk: { code: "teacherInUse" },
} as const;

const DELETE_CONFIG = { table: teachers, entity: "teacher", area: "teachers", errors: TEACHER_ERRORS } as const;

/** Every subject must belong to `centerId`; otherwise the field `subjectIds` is `notInBranch`. */
async function assertSubjectsInCenter(ex: Executor, centerId: string, subjectIds: string[]) {
  if (subjectIds.length === 0) return;
  const found = await ex
    .select({ id: subjects.id })
    .from(subjects)
    .where(and(eq(subjects.centerId, centerId), inArray(subjects.id, subjectIds)));
  if (found.length !== subjectIds.length) {
    throw new ValidationError("notInBranch", { subjectIds: { code: "notInBranch" } });
  }
}

async function replaceSubjects(ex: Executor, teacherId: string, centerId: string, subjectIds: string[]) {
  await ex
    .delete(teacherSubjects)
    .where(and(eq(teacherSubjects.teacherId, teacherId), eq(teacherSubjects.centerId, centerId)));
  if (subjectIds.length > 0) {
    await ex.insert(teacherSubjects).values(subjectIds.map((subjectId) => ({ teacherId, centerId, subjectId })));
  }
}

const fields = (d: TeacherInput) => ({
  name: d.name,
  nameEn: d.nameEn,
  phone: d.phone,
  bio: d.bio,
  bioEn: d.bioEn,
  showOnWebsite: d.showOnWebsite,
});

/** The teachers in scope, by branch name then teacher name, with their subjects. */
export async function listTeachers(db: Db, actor: Actor, scope: CenterScope): Promise<TeacherRow[]> {
  requirePermission(actor, "teachers.view");
  const rows = await db
    .select({
      id: teachers.id,
      centerId: teachers.centerId,
      centerName: centers.name,
      centerNameEn: centers.nameEn,
      name: teachers.name,
      nameEn: teachers.nameEn,
      phone: teachers.phone,
      active: teachers.active,
      showOnWebsite: teachers.showOnWebsite,
      hasPhoto: sql<boolean>`exists (
        select 1 from ${teacherPhotos}
        where ${teacherPhotos.teacherId} = ${teachers.id} and ${teacherPhotos.centerId} = ${teachers.centerId}
      )`,
      bio: teachers.bio,
      bioEn: teachers.bioEn,
    })
    .from(teachers)
    .innerJoin(centers, eq(centers.id, teachers.centerId))
    .where(centerFilter(teachers.centerId, scope))
    .orderBy(asc(centers.name), asc(teachers.name));
  if (rows.length === 0) return [];

  const links = await db
    .select({
      teacherId: teacherSubjects.teacherId,
      id: subjects.id,
      name: subjects.name,
      nameEn: subjects.nameEn,
    })
    .from(teacherSubjects)
    .innerJoin(subjects, and(eq(subjects.id, teacherSubjects.subjectId), eq(subjects.centerId, teacherSubjects.centerId)))
    .where(centerFilter(teacherSubjects.centerId, scope))
    .orderBy(asc(subjects.name));
  const byTeacher = new Map<string, TeacherRow["subjects"]>();
  for (const l of links) {
    const list = byTeacher.get(l.teacherId) ?? [];
    list.push({ id: l.id, name: l.name, nameEn: l.nameEn });
    byTeacher.set(l.teacherId, list);
  }
  return rows.map((r) => ({ ...r, subjects: byTeacher.get(r.id) ?? [] }));
}

/**
 * Creates the teacher, their subjects and, when given, their photo in one transaction, all
 * under `teachers.add`: a photo that fails leaves nothing written. The photo's stored type
 * is the sniffed one, never a declared one.
 */
export async function createTeacher(
  db: Db,
  actor: Actor,
  scope: CenterScope,
  input: unknown,
  photo: { bytes: Uint8Array; size: number } | null = null,
): Promise<{ id: string }> {
  requirePermission(actor, "teachers.add");
  const data = parse(input);
  const contentType = photo ? checkTeacherPhoto(photo) : null;
  const centerId = requireWriteCenter(scope);
  try {
    return await db.transaction(async (tx) => {
      await assertSubjectsInCenter(tx, centerId, data.subjectIds);
      const [row] = await tx.insert(teachers).values({ ...fields(data), centerId }).returning({ id: teachers.id });
      await replaceSubjects(tx, row.id, centerId, data.subjectIds);
      await recordActivity(tx, {
        actor,
        centerId,
        action: "teacher.create",
        entity: "teacher",
        entityId: row.id,
        details: { name: data.name, subjects: data.subjectIds.length },
      });
      if (photo && contentType) {
        await tx
          .insert(teacherPhotos)
          .values({ teacherId: row.id, centerId, contentType, bytes: Buffer.from(photo.bytes) });
        await recordActivity(tx, {
          actor,
          centerId,
          action: "teacher.photo",
          entity: "teacher",
          entityId: row.id,
          details: { name: data.name, removed: false },
        });
      }
      return row;
    });
  } catch (err) {
    return translateDbError(err, TEACHER_ERRORS);
  }
}

/** Updates the teacher and replaces their subjects in one transaction; subjects come from the teacher's own center. */
export async function updateTeacher(
  db: Db,
  actor: Actor,
  scope: CenterScope,
  id: string,
  input: unknown,
): Promise<void> {
  requirePermission(actor, "teachers.edit");
  const data = parse(input);
  if (!isUuid(id)) throw new NotFoundError();
  try {
    await db.transaction(async (tx) => {
      const row = await loadScoped(tx, teachers, scope, id);
      await assertSubjectsInCenter(tx, row.centerId, data.subjectIds);
      await tx
        .update(teachers)
        .set(fields(data))
        .where(and(eq(teachers.id, row.id), eq(teachers.centerId, row.centerId)));
      await replaceSubjects(tx, row.id, row.centerId, data.subjectIds);
      await recordActivity(tx, {
        actor,
        centerId: row.centerId,
        action: "teacher.update",
        entity: "teacher",
        entityId: row.id,
        details: { name: data.name, subjects: data.subjectIds.length },
      });
    });
  } catch (err) {
    return translateDbError(err, TEACHER_ERRORS);
  }
}

export async function setTeacherActive(
  db: Db,
  actor: Actor,
  scope: CenterScope,
  id: string,
  active: boolean,
): Promise<void> {
  requirePermission(actor, "teachers.edit");
  if (!isUuid(id)) throw new NotFoundError();
  await db.transaction(async (tx) => {
    const row = await loadScoped(tx, teachers, scope, id);
    await tx
      .update(teachers)
      .set({ active })
      .where(and(eq(teachers.id, row.id), eq(teachers.centerId, row.centerId)));
    await recordActivity(tx, {
      actor,
      centerId: row.centerId,
      action: active ? "teacher.activate" : "teacher.deactivate",
      entity: "teacher",
      entityId: row.id,
      details: { name: row.name },
    });
  });
}

/** Deletes a teacher nobody references (subjects and photo go with them); a group using them reads as `teacherInUse`. */
export async function deleteTeacher(db: Db, actor: Actor, scope: CenterScope, id: string): Promise<void> {
  return deleteNamed(db, actor, scope, DELETE_CONFIG, id);
}
