import { and, eq } from "drizzle-orm";
import { teacherPhotos, teachers } from "@/db/schema";
import type { Db } from "@/db/types";
import { NotFoundError, ValidationError } from "@/lib/errors";
import { PHOTO_MAX_BYTES, sniffImageType, type ImageType } from "@/lib/image-type";
import { requirePermission } from "@/lib/permissions";
import { recordActivity } from "../activity";
import type { Actor } from "../actor";
import { centerFilter, isUuid, type CenterScope } from "../scope";
import { loadScoped } from "./named-items";

/**
 * Checks a photo and returns its type. Neither the declared size nor the declared type is
 * trusted: the bytes themselves are measured and sniffed. Throws `photoSize` / `photoType`.
 */
export function checkTeacherPhoto(file: { bytes: Uint8Array; size: number }): ImageType {
  if (Math.max(file.size, file.bytes.byteLength) > PHOTO_MAX_BYTES) {
    throw new ValidationError("photoSize", { photo: { code: "photoSize" } });
  }
  const contentType = sniffImageType(file.bytes);
  if (!contentType) throw new ValidationError("photoType", { photo: { code: "photoType" } });
  return contentType;
}

/** Validates and stores (replaces) a teacher's photo. The stored type is the sniffed one, never a declared one. */
export async function setTeacherPhoto(
  db: Db,
  actor: Actor,
  scope: CenterScope,
  teacherId: string,
  file: { bytes: Uint8Array; size: number },
): Promise<void> {
  requirePermission(actor, "settings.manage");
  const contentType = checkTeacherPhoto(file);
  if (!isUuid(teacherId)) throw new NotFoundError();

  await db.transaction(async (tx) => {
    const row = await loadScoped(tx, teachers, scope, teacherId);
    const bytes = Buffer.from(file.bytes);
    await tx
      .insert(teacherPhotos)
      .values({ teacherId: row.id, centerId: row.centerId, contentType, bytes })
      .onConflictDoUpdate({
        target: teacherPhotos.teacherId,
        set: { contentType, bytes, updatedAt: new Date() },
      });
    await recordActivity(tx, {
      actor,
      centerId: row.centerId,
      action: "teacher.photo",
      entity: "teacher",
      entityId: row.id,
      details: { name: row.name, removed: false },
    });
  });
}

export async function removeTeacherPhoto(db: Db, actor: Actor, scope: CenterScope, teacherId: string): Promise<void> {
  requirePermission(actor, "settings.manage");
  if (!isUuid(teacherId)) throw new NotFoundError();
  await db.transaction(async (tx) => {
    const row = await loadScoped(tx, teachers, scope, teacherId);
    await tx
      .delete(teacherPhotos)
      .where(and(eq(teacherPhotos.teacherId, row.id), eq(teacherPhotos.centerId, row.centerId)));
    await recordActivity(tx, {
      actor,
      centerId: row.centerId,
      action: "teacher.photo",
      entity: "teacher",
      entityId: row.id,
      details: { name: row.name, removed: true },
    });
  });
}

/** The photo, if the teacher is in scope; a missing photo, a missing teacher and another branch's teacher all read as not found. */
export async function loadTeacherPhoto(
  db: Db,
  actor: Actor,
  scope: CenterScope,
  teacherId: string,
): Promise<{ contentType: string; bytes: Uint8Array }> {
  requirePermission(actor, "settings.manage");
  if (!isUuid(teacherId)) throw new NotFoundError();
  const [row] = await db
    .select({ contentType: teacherPhotos.contentType, bytes: teacherPhotos.bytes })
    .from(teacherPhotos)
    .where(and(eq(teacherPhotos.teacherId, teacherId), centerFilter(teacherPhotos.centerId, scope)));
  if (!row) throw new NotFoundError();
  return { contentType: row.contentType, bytes: new Uint8Array(row.bytes) };
}
