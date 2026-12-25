import { and, count, desc, eq, exists, gte, inArray, lt, sql, type SQL } from "drizzle-orm";
import { activityLog, campaigns, centers, groups, levels, students, subjects, teachers, user } from "@/db/schema";
import type { Db } from "@/db/types";
import { cairoDayStart, nextDate } from "@/lib/cairo-today";
import { ValidationError } from "@/lib/errors";
import { can, requirePermission } from "@/lib/permissions";
import type { Actor } from "./actor";
import { isUuid, type CenterScope } from "./scope";
import { groupParts, isIsoDate, toGroupParts, type GroupNameParts } from "./students/enrollments";
import { MONEY_ACTION, plainDetails, type HistoryDetails } from "./students/student-reads";

// «سجل النشاط»: who did what and when, in the scope's branches, newest first. "All branches"
// (developer and owner only) also shows what belongs to no branch any more, such as a purge.

/** The log's filter by subject, each with the first part of its actions' keys. */
export const ACTIVITY_AREAS = {
  payments: ["payment", "charge", "requirement"],
  students: ["student", "enrollment", "parent", "login", "card_batch", "term_cleanup"],
  attendance: ["attendance"],
  exams: ["exam"],
  campaigns: ["campaign", "whatsapp_connection", "whatsapp_sender", "whatsapp_phone"],
  setup: ["level", "subject", "room", "teacher", "group"],
  accounts: ["account", "permission_set"],
  branches: ["branch", "social_link"],
} as const satisfies Record<string, readonly string[]>;
export type ActivityArea = keyof typeof ACTIVITY_AREAS;

export const isActivityArea = (v: string): v is ActivityArea => Object.hasOwn(ACTIVITY_AREAS, v);

export type ActivityRow = {
  id: string;
  action: string;
  entity: string;
  entityId: string | null;
  /** ISO timestamp. */
  at: string;
  /** Who did it; null for the nightly jobs, or an account that is gone. */
  by: string | null;
  /** Money details are left out without `payments.view`. */
  details: HistoryDetails;
  studentName: string | null;
  campaignName: string | null;
  group: GroupNameParts | null;
  branchName: string | null;
  branchNameEn: string | null;
};

export type ActivityQuery = {
  /** Cairo days, both included. */
  from: string;
  to: string;
  area?: ActivityArea | null;
  userId?: string | null;
  /** From 1. */
  page?: number;
};

export const ACTIVITY_PAGE = 50;

/** The scope's rows; "All branches" is every row, those of deleted branches too. */
const inScope = (scope: CenterScope): SQL | undefined =>
  scope.kind === "all" ? undefined : eq(activityLog.centerId, scope.centerId);

export async function listActivity(
  db: Db,
  actor: Actor,
  scope: CenterScope,
  q: ActivityQuery,
): Promise<{ rows: ActivityRow[]; total: number }> {
  requirePermission(actor, "activityLog.view");
  if (!isIsoDate(q.from) || !isIsoDate(q.to)) throw new ValidationError("invalidDate");
  const page = Math.max(1, Math.trunc(q.page ?? 1));
  const where = and(
    inScope(scope),
    gte(activityLog.createdAt, cairoDayStart(q.from)),
    lt(activityLog.createdAt, cairoDayStart(nextDate(q.to))),
    q.area ? inArray(sql`split_part(${activityLog.action}, '.', 1)`, [...ACTIVITY_AREAS[q.area]]) : undefined,
    q.userId ? eq(activityLog.userId, q.userId) : undefined,
  );
  const [found, [totals]] = await Promise.all([
    db
      .select({
        id: activityLog.id,
        action: activityLog.action,
        entity: activityLog.entity,
        entityId: activityLog.entityId,
        createdAt: activityLog.createdAt,
        by: user.name,
        details: activityLog.details,
        branchName: centers.name,
        branchNameEn: centers.nameEn,
      })
      .from(activityLog)
      .leftJoin(user, eq(user.id, activityLog.userId))
      .leftJoin(centers, eq(centers.id, activityLog.centerId))
      .where(where)
      .orderBy(desc(activityLog.createdAt), desc(activityLog.id))
      .limit(ACTIVITY_PAGE)
      .offset((page - 1) * ACTIVITY_PAGE),
    db.select({ n: count() }).from(activityLog).where(where),
  ]);

  const seesMoney = can(actor, "payments.view");
  const rows = found.map((r) => ({
    ...r,
    details: seesMoney || !MONEY_ACTION.test(r.action) ? plainDetails(r.details) : {},
  }));
  const groupIdOf = (r: (typeof rows)[number]) =>
    r.entity === "group" ? r.entityId : typeof r.details.groupId === "string" ? r.details.groupId : null;
  const studentIdOf = (r: (typeof rows)[number]) =>
    r.entity === "student" ? r.entityId : typeof r.details.studentId === "string" ? r.details.studentId : null;
  const ids = (pick: (r: (typeof rows)[number]) => string | null) => [
    ...new Set(rows.map(pick).filter((id): id is string => isUuid(id))),
  ];
  // Names are looked up for rows already in scope, by id.
  const [studentNames, campaignNames, groupNames] = await Promise.all([
    namesOf(ids(studentIdOf), (list) =>
      db.select({ id: students.id, name: students.fullName }).from(students).where(inArray(students.id, list)),
    ),
    namesOf(ids((r) => (r.entity === "campaign" ? r.entityId : null)), (list) =>
      db.select({ id: campaigns.id, name: campaigns.name }).from(campaigns).where(inArray(campaigns.id, list)),
    ),
    groupNamesOf(db, ids(groupIdOf)),
  ]);

  return {
    total: totals?.n ?? 0,
    rows: rows.map((r) => ({
      id: r.id,
      action: r.action,
      entity: r.entity,
      entityId: r.entityId,
      at: r.createdAt.toISOString(),
      by: r.by,
      details: r.details,
      studentName: studentNames.get(studentIdOf(r) ?? "") ?? null,
      campaignName: r.entity === "campaign" ? (campaignNames.get(r.entityId ?? "") ?? null) : null,
      group: groupNames.get(groupIdOf(r) ?? "") ?? null,
      branchName: r.branchName,
      branchNameEn: r.branchNameEn,
    })),
  };
}

async function namesOf(
  ids: string[],
  read: (ids: string[]) => Promise<{ id: string; name: string }[]>,
): Promise<Map<string, string>> {
  if (ids.length === 0) return new Map();
  return new Map((await read(ids)).map((r) => [r.id, r.name]));
}

async function groupNamesOf(db: Db, ids: string[]): Promise<Map<string, GroupNameParts>> {
  if (ids.length === 0) return new Map();
  const found = await db
    .select({ id: groups.id, ...groupParts })
    .from(groups)
    .innerJoin(levels, and(eq(levels.id, groups.levelId), eq(levels.centerId, groups.centerId)))
    .innerJoin(subjects, and(eq(subjects.id, groups.subjectId), eq(subjects.centerId, groups.centerId)))
    .innerJoin(teachers, and(eq(teachers.id, groups.teacherId), eq(teachers.centerId, groups.centerId)))
    .where(inArray(groups.id, ids));
  return new Map(found.map((g) => [g.id, toGroupParts(g)]));
}

/** Everyone with something in the scope's log, by name, for the filter (`activityLog.view`). */
export async function activityPeople(db: Db, actor: Actor, scope: CenterScope): Promise<{ id: string; name: string }[]> {
  requirePermission(actor, "activityLog.view");
  return db
    .select({ id: user.id, name: user.name })
    .from(user)
    .where(
      exists(
        db
          .select({ one: sql`1` })
          .from(activityLog)
          .where(and(eq(activityLog.userId, user.id), inScope(scope))),
      ),
    )
    .orderBy(user.name, user.id);
}
