import "server-only";
import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";
import { centers, groupPauses, groups, levels, subjects, teacherPhotos, teacherSubjects, teachers } from "@/db/schema";
import type { Db } from "@/db/types";
import { cairoToday } from "@/lib/cairo-today";
import { isUuid } from "@/lib/uuid";
import type { SiteBranch, SiteGroup, SiteTeacher } from "./types";

export type { SiteBranch, SiteGroup, SiteTeacher } from "./types";

/** Only active, non-deleted branches are public. */
const visibleBranch = and(eq(centers.active, true), isNull(centers.deletedAt));

const hhmm = (t: string): string => t.slice(0, 5);

export async function listSiteBranches(db: Db): Promise<SiteBranch[]> {
  return db
    .select({
      id: centers.id,
      code: centers.code,
      name: centers.name,
      nameEn: centers.nameEn,
      address: centers.address,
      addressEn: centers.addressEn,
      mapUrl: centers.mapUrl,
      phones: centers.phones,
    })
    .from(centers)
    .where(visibleBranch)
    .orderBy(asc(centers.createdAt), asc(centers.id));
}

export async function listSiteTeachers(db: Db): Promise<SiteTeacher[]> {
  const rows = await db
    .select({
      id: teachers.id,
      branchId: teachers.centerId,
      name: teachers.name,
      nameEn: teachers.nameEn,
      bio: teachers.bio,
      bioEn: teachers.bioEn,
      photoUpdatedAt: teacherPhotos.updatedAt,
    })
    .from(teachers)
    .innerJoin(centers, eq(centers.id, teachers.centerId))
    .leftJoin(
      teacherPhotos,
      and(eq(teacherPhotos.teacherId, teachers.id), eq(teacherPhotos.centerId, teachers.centerId)),
    )
    .where(and(visibleBranch, eq(teachers.active, true), eq(teachers.showOnWebsite, true)))
    .orderBy(asc(teachers.name), asc(teachers.id));
  if (rows.length === 0) return [];

  const links = await db
    .select({
      teacherId: teacherSubjects.teacherId,
      id: subjects.id,
      name: subjects.name,
      nameEn: subjects.nameEn,
    })
    .from(teacherSubjects)
    .innerJoin(
      subjects,
      and(eq(subjects.id, teacherSubjects.subjectId), eq(subjects.centerId, teacherSubjects.centerId)),
    )
    .where(
      inArray(
        teacherSubjects.teacherId,
        rows.map((r) => r.id),
      ),
    )
    .orderBy(asc(subjects.name), asc(subjects.id));
  const byTeacher = new Map<string, SiteTeacher["subjects"]>();
  for (const l of links) {
    const list = byTeacher.get(l.teacherId) ?? [];
    list.push({ id: l.id, name: l.name, nameEn: l.nameEn });
    byTeacher.set(l.teacherId, list);
  }

  return rows.map((r) => ({
    id: r.id,
    branchId: r.branchId,
    name: r.name,
    nameEn: r.nameEn,
    bio: r.bio,
    bioEn: r.bioEn,
    photoVersion: r.photoUpdatedAt ? r.photoUpdatedAt.getTime() : null,
    subjects: byTeacher.get(r.id) ?? [],
  }));
}

/** A branch's website timetable. A group paused for the current Cairo month is left off; a hidden teacher reads as `null`. */
export async function listSiteTimetable(db: Db, branchId: string, now: Date = new Date()): Promise<SiteGroup[]> {
  if (!isUuid(branchId)) return [];
  const { month } = cairoToday(now);
  const rows = await db
    .select({
      id: groups.id,
      levelId: levels.id,
      levelName: levels.name,
      levelNameEn: levels.nameEn,
      levelSortOrder: levels.sortOrder,
      subjectId: subjects.id,
      subjectName: subjects.name,
      subjectNameEn: subjects.nameEn,
      teacherName: teachers.name,
      teacherNameEn: teachers.nameEn,
      weekdays: groups.weekdays,
      startTime: groups.startTime,
      endTime: groups.endTime,
    })
    .from(groups)
    .innerJoin(centers, eq(centers.id, groups.centerId))
    .innerJoin(levels, and(eq(levels.id, groups.levelId), eq(levels.centerId, groups.centerId)))
    .innerJoin(subjects, and(eq(subjects.id, groups.subjectId), eq(subjects.centerId, groups.centerId)))
    .leftJoin(
      teachers,
      and(
        eq(teachers.id, groups.teacherId),
        eq(teachers.centerId, groups.centerId),
        eq(teachers.active, true),
        eq(teachers.showOnWebsite, true),
      ),
    )
    .where(
      and(
        visibleBranch,
        eq(groups.centerId, branchId),
        eq(groups.active, true),
        eq(groups.showOnWebsite, true),
        sql`not exists (
          select 1 from ${groupPauses}
          where ${groupPauses.groupId} = ${groups.id} and ${groupPauses.centerId} = ${groups.centerId}
            and ${groupPauses.fromMonth} <= ${month} and ${month} <= ${groupPauses.toMonth}
        )`,
      ),
    )
    .orderBy(asc(levels.sortOrder), asc(subjects.name), asc(groups.startTime), asc(groups.id));
  return rows.map((r) => ({
    id: r.id,
    level: { id: r.levelId, name: r.levelName, nameEn: r.levelNameEn, sortOrder: r.levelSortOrder },
    subject: { id: r.subjectId, name: r.subjectName, nameEn: r.subjectNameEn },
    teacher: r.teacherName === null ? null : { name: r.teacherName, nameEn: r.teacherNameEn },
    weekdays: r.weekdays,
    startTime: hhmm(r.startTime),
    endTime: hhmm(r.endTime),
  }));
}

/** The photo of a visible teacher (shown, active, in a visible branch); anything else is `null`. */
export async function loadSitePhoto(db: Db, teacherId: string): Promise<{ bytes: Buffer; contentType: string } | null> {
  if (!isUuid(teacherId)) return null;
  const [row] = await db
    .select({ bytes: teacherPhotos.bytes, contentType: teacherPhotos.contentType })
    .from(teacherPhotos)
    .innerJoin(
      teachers,
      and(eq(teachers.id, teacherPhotos.teacherId), eq(teachers.centerId, teacherPhotos.centerId)),
    )
    .innerJoin(centers, eq(centers.id, teachers.centerId))
    .where(and(eq(teacherPhotos.teacherId, teacherId), visibleBranch, eq(teachers.active, true), eq(teachers.showOnWebsite, true)))
    .limit(1);
  return row ? { bytes: Buffer.from(row.bytes), contentType: row.contentType } : null;
}
