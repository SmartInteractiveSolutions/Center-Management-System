import { and, asc, count, desc, eq, gt, inArray, isNull, lte, or, sql, type SQL } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { z } from "zod";
import {
  activityLog,
  centers,
  enrollments,
  levels,
  parents,
  studentCards,
  students,
  termCleanups,
  user,
} from "@/db/schema";
import type { Db, Executor } from "@/db/types";
import { cairoDate } from "@/lib/cairo-today";
import { ForbiddenError, NotFoundError, ValidationError } from "@/lib/errors";
import { canRunTermCleanup } from "@/lib/permissions";
import { recordActivity } from "../activity";
import type { Actor } from "../actor";
import { pgErrorInfo } from "../db-errors";
import { logServerError } from "../log";
import { branchBalances } from "../payments/ledger";
import { assertInScope, centerFilter, isUuid, requireWriteCenter, type CenterScope } from "../scope";
import { parseInput } from "../validate";
import { enrollmentQuery, toGroupParts, type GroupNameParts } from "./enrollments";
import { banTermCleanupLogins, liftTermCleanupBans } from "./login-bans";
import { notHiddenParent, notHiddenStudent } from "./visible";

// The new-term clean-up (spec §10). Starting one hides every student (inactive and deleted
// ones too) and every parent of one branch at once: `cleanup_id` is set, their active cards
// are retired (`term`) and their logins banned. For 7 days it can be undone; after that the
// purge job erases the students, parents, enrolments and logins. Card rows stay, retired
// with the student link nulled, and numbering continues (`code_prefixes` is never touched).
//
// A clean-up's state comes from its row: pending while not undone and before `purge_after`;
// undone once `undone_at` is set; waiting to be erased after `purge_after` until the purge
// job has run; erased once it has. The purge leaves one `term_cleanup.purge` activity row
// per clean-up, and that row is what marks it purged (the frozen 0008 schema has no column
// for it), so running the purge again does nothing.

export const CLEANUP_UNDO_DAYS = 7;
const DAY_MS = 24 * 60 * 60 * 1000;

/** What a clean-up hides (the confirm screen) and hid (its row's `counts`). */
export type TermCleanupCounts = {
  students: number;
  parents: number;
  enrollments: number;
  /** Active cards, retired by the clean-up. */
  cards: number;
  studentLogins: number;
  parentLogins: number;
  /**
   * Students who owe money, and the total they owe in piasters; null when not counted (a
   * clean-up started before payments).
   */
  owing: number | null;
  owingTotal: number | null;
};

/**
 * `pending`: can be undone. `undone`. `waiting`: the undo window ended, the purge job hasn't
 * erased it yet (no undo). `erased`: the purge job ran (its activity row exists).
 */
export type TermCleanupStatus = "pending" | "undone" | "waiting" | "erased";

export type TermCleanupRow = {
  id: string;
  status: TermCleanupStatus;
  counts: TermCleanupCounts;
  createdAt: Date;
  createdByName: string | null;
  purgeAfter: Date;
  undoneAt: Date | null;
  undoneByName: string | null;
  /** When the purge job erased it; null unless `erased`. */
  erasedAt: Date | null;
  /** Whole days left to undo, rounded up; 0 unless pending. */
  daysLeft: number;
};

/** Undo stopped: a returning family registered again in the window with one of these phones. */
export class CleanupClashError extends ValidationError {
  readonly details: { phones: string[] };

  constructor(phones: string[]) {
    super({ code: "cleanupClashes", params: { phones: { list: phones } } });
    this.details = { phones };
  }
}

function requireCleanupRunner(actor: Actor): void {
  if (!canRunTermCleanup(actor)) throw new ForbiddenError();
}

const startSchema = z.object({ confirmName: z.string("confirmName").trim() });

/** The students a clean-up hid (a subquery of ids). */
const studentsOf = (ex: Executor, cleanupId: string) =>
  ex.select({ id: students.id }).from(students).where(eq(students.cleanupId, cleanupId));

/** The logins of the students and parents a clean-up hid (subqueries of user ids). */
const loginsOf = (ex: Executor, cleanupId: string) => [
  ex.select({ id: students.userId }).from(students).where(eq(students.cleanupId, cleanupId)),
  ex.select({ id: parents.userId }).from(parents).where(eq(parents.cleanupId, cleanupId)),
];

const n = (v: unknown) => Number(v ?? 0);

/** What a clean-up of `centerId` would hide at `now`: every row not already hidden. */
async function visibleCounts(ex: Executor, centerId: string, now: Date): Promise<TermCleanupCounts> {
  const notHidden = and(eq(students.centerId, centerId), isNull(students.cleanupId))!;
  const [[s], [p], [e], [c], balances] = await Promise.all([
    ex
      .select({ students: count(), logins: count(students.userId) })
      .from(students)
      .where(notHidden),
    ex
      .select({ parents: count(), logins: count(parents.userId) })
      .from(parents)
      .where(and(eq(parents.centerId, centerId), isNull(parents.cleanupId))),
    ex
      .select({ n: count() })
      .from(enrollments)
      .innerJoin(students, and(eq(students.id, enrollments.studentId), eq(students.centerId, enrollments.centerId)))
      .where(notHidden),
    ex
      .select({ n: count() })
      .from(studentCards)
      .innerJoin(students, and(eq(students.id, studentCards.studentId), eq(students.centerId, studentCards.centerId)))
      .where(and(notHidden, eq(studentCards.status, "active"))),
    branchBalances(ex, centerId, cairoDate(now)),
  ]);
  const owed = [...balances.values()].map((b) => b.owes).filter((v) => v > 0);
  return {
    students: n(s?.students),
    parents: n(p?.parents),
    enrollments: n(e?.n),
    cards: n(c?.n),
    studentLogins: n(s?.logins),
    parentLogins: n(p?.logins),
    owing: owed.length,
    owingTotal: owed.reduce((sum, v) => sum + v, 0),
  };
}

/** The counts a row stored, with a missing key read as 0, or as null (not counted) for what was owed. */
function storedCounts(raw: unknown): TermCleanupCounts {
  const r = (typeof raw === "object" && raw !== null ? raw : {}) as Record<string, unknown>;
  return {
    students: n(r.students),
    parents: n(r.parents),
    enrollments: n(r.enrollments),
    cards: n(r.cards),
    studentLogins: n(r.studentLogins),
    parentLogins: n(r.parentLogins),
    owing: r.owing == null ? null : n(r.owing),
    owingTotal: r.owingTotal == null ? null : n(r.owingTotal),
  };
}

/** What starting a clean-up of the scope's one branch would hide (the confirm screen's counts). */
export async function termCleanupPreview(
  db: Db,
  actor: Actor,
  scope: CenterScope,
  now: Date = new Date(),
): Promise<TermCleanupCounts> {
  requireCleanupRunner(actor);
  return visibleCounts(db, requireWriteCenter(scope), now);
}

/**
 * Starts a clean-up of the scope's one branch, once its name (Arabic or English) is typed
 * back. In one transaction, under a lock on the branch: the clean-up row (undo until now + 7
 * days), every student (inactive and deleted too) and parent hidden, their active cards
 * retired (`term`), their logins banned as `term-cleanup` unless already banned for another
 * reason (R21), every one of those logins signed out, and `term_cleanup.start` recorded.
 * Only one pending clean-up per branch (`cleanupPending`).
 */
export async function startTermCleanup(
  db: Db,
  actor: Actor,
  scope: CenterScope,
  input: unknown,
): Promise<{ id: string }> {
  requireCleanupRunner(actor);
  const centerId = requireWriteCenter(scope);
  const { confirmName } = parseInput(startSchema, input);
  return db.transaction(async (tx) => {
    const [center] = await tx
      .select({ id: centers.id, name: centers.name, nameEn: centers.nameEn, code: centers.code })
      .from(centers)
      .where(and(eq(centers.id, centerId), isNull(centers.deletedAt)))
      .for("update");
    if (!center) throw new NotFoundError();
    const names = [center.name.trim(), center.nameEn?.trim() ?? ""].filter((v) => v !== "");
    if (!names.includes(confirmName)) {
      throw new ValidationError("invalid", { confirmName: { code: "confirmName" } });
    }

    const now = new Date();
    const [pending] = await tx
      .select({ id: termCleanups.id })
      .from(termCleanups)
      .where(
        and(
          eq(termCleanups.centerId, centerId),
          isNull(termCleanups.undoneAt),
          gt(termCleanups.purgeAfter, now),
        ),
      )
      .limit(1);
    if (pending) throw new ValidationError("cleanupPending");

    const counts = await visibleCounts(tx, centerId, now);
    const [cleanup] = await tx
      .insert(termCleanups)
      .values({
        centerId,
        createdBy: actor.userId,
        createdAt: now,
        purgeAfter: new Date(now.getTime() + CLEANUP_UNDO_DAYS * DAY_MS),
        counts,
      })
      .returning({ id: termCleanups.id });

    // Parents before students: a desk registering against a family share-locks it, so this
    // waits for that registration, and the students update after it (a new statement, so a
    // new snapshot) hides the student too. A registration that comes after finds the family
    // hidden. Either way no visible student is left pointing at a hidden parent.
    // The branch row's FOR UPDATE above also serialises inserts: every new student, parent
    // or card row takes FOR KEY SHARE on its branch through the center_id foreign key, so a
    // desk inserting now waits for this transaction to finish (and this lock waited for any
    // desk that had already inserted). If a desk holds a family's share lock and then tries
    // to insert while this transaction waits on that family, Postgres detects the deadlock
    // and aborts one side; both run in transactions, so the aborted one leaves nothing half done.
    await tx
      .update(parents)
      .set({ cleanupId: cleanup.id })
      .where(and(eq(parents.centerId, centerId), isNull(parents.cleanupId)));
    await tx
      .update(students)
      .set({ cleanupId: cleanup.id })
      .where(and(eq(students.centerId, centerId), isNull(students.cleanupId)));
    await tx
      .update(studentCards)
      .set({ status: "retired", retiredReason: "term", retiredAt: now })
      .where(
        and(
          eq(studentCards.centerId, centerId),
          eq(studentCards.status, "active"),
          inArray(studentCards.studentId, studentsOf(tx, cleanup.id)),
        ),
      );
    for (const logins of loginsOf(tx, cleanup.id)) await banTermCleanupLogins(tx, logins);

    await recordActivity(tx, {
      actor,
      centerId,
      action: "term_cleanup.start",
      entity: "term_cleanup",
      entityId: cleanup.id,
      details: { name: center.name, code: center.code, counts },
    });
    return { id: cleanup.id };
  });
}

/** The scope's clean-ups, newest first (at most 50), with their counts and state at `now`. */
export async function listTermCleanups(
  db: Db,
  actor: Actor,
  scope: CenterScope,
  now: Date = new Date(),
): Promise<TermCleanupRow[]> {
  requireCleanupRunner(actor);
  const creator = alias(user, "creator");
  const undoer = alias(user, "undoer");
  const rows = await db
    .select({
      id: termCleanups.id,
      counts: termCleanups.counts,
      createdAt: termCleanups.createdAt,
      createdByName: creator.name,
      purgeAfter: termCleanups.purgeAfter,
      undoneAt: termCleanups.undoneAt,
      undoneByName: undoer.name,
    })
    .from(termCleanups)
    .leftJoin(creator, eq(creator.id, termCleanups.createdBy))
    .leftJoin(undoer, eq(undoer.id, termCleanups.undoneBy))
    .where(centerFilter(termCleanups.centerId, scope))
    .orderBy(desc(termCleanups.createdAt), asc(termCleanups.id))
    .limit(50);
  // Erased means the purge job really ran: its activity row, not the date.
  const marks =
    rows.length === 0
      ? []
      : await db
          .select({ id: activityLog.entityId, at: activityLog.createdAt })
          .from(activityLog)
          .where(
            and(
              eq(activityLog.entity, "term_cleanup"),
              eq(activityLog.action, "term_cleanup.purge"),
              inArray(
                activityLog.entityId,
                rows.map((r) => r.id),
              ),
            ),
          );
  const erasedAt = new Map<string, Date>();
  for (const m of marks) if (m.id && !erasedAt.has(m.id)) erasedAt.set(m.id, m.at);
  return rows.map((r) => {
    const erased = erasedAt.get(r.id) ?? null;
    const status: TermCleanupStatus = r.undoneAt
      ? "undone"
      : erased
        ? "erased"
        : now < r.purgeAfter
          ? "pending"
          : "waiting";
    return {
      ...r,
      counts: storedCounts(r.counts),
      status,
      erasedAt: erased,
      daysLeft: status === "pending" ? Math.ceil((r.purgeAfter.getTime() - now.getTime()) / DAY_MS) : 0,
    };
  });
}

/**
 * Phones of the clean-up's parents (not deleted, so they would come back visible) that a
 * visible parent of the branch now holds: a returning family registered again in the window.
 */
async function clashingPhones(ex: Executor, centerId: string, cleanupId: string): Promise<string[]> {
  const current = alias(parents, "current");
  const rows = await ex
    .selectDistinct({ phone: parents.phone })
    .from(parents)
    .innerJoin(current, and(eq(current.centerId, parents.centerId), eq(current.phone, parents.phone)))
    .where(
      and(
        eq(parents.cleanupId, cleanupId),
        eq(parents.centerId, centerId),
        isNull(parents.deletedAt),
        isNull(current.cleanupId),
        isNull(current.deletedAt),
      ),
    )
    .orderBy(asc(parents.phone));
  return rows.map((r) => r.phone);
}

/**
 * Undoes a pending clean-up of the scope before `purge_after` (else `undoExpired`). A phone
 * clash with a family registered again in the window stops it first (`cleanupClashes`, with
 * the phones), so nothing changes half-way. Otherwise, in one transaction: the cards this
 * clean-up retired (`term`, of its students) are active again, only the `term-cleanup` bans
 * are lifted, the students and parents are shown again, and `term_cleanup.undo` is recorded.
 * An already undone clean-up is left as it is.
 */
export async function undoTermCleanup(
  db: Db,
  actor: Actor,
  scope: CenterScope,
  cleanupId: string,
  now: Date = new Date(),
): Promise<void> {
  requireCleanupRunner(actor);
  if (!isUuid(cleanupId)) throw new NotFoundError();
  // Set inside the transaction; read by the race handler below.
  let centerOfCleanup = null as string | null;
  try {
    await db.transaction(async (tx) => {
      const [cleanup] = await tx
        .select({
          id: termCleanups.id,
          centerId: termCleanups.centerId,
          purgeAfter: termCleanups.purgeAfter,
          undoneAt: termCleanups.undoneAt,
          counts: termCleanups.counts,
        })
        .from(termCleanups)
        .where(and(eq(termCleanups.id, cleanupId), centerFilter(termCleanups.centerId, scope)))
        .for("update");
      if (!cleanup) throw new NotFoundError();
      assertInScope(scope, cleanup.centerId);
      centerOfCleanup = cleanup.centerId;
      if (cleanup.undoneAt) return;
      if (now >= cleanup.purgeAfter) throw new ValidationError("undoExpired");

      const phones = await clashingPhones(tx, cleanup.centerId, cleanup.id);
      if (phones.length > 0) throw new CleanupClashError(phones);

      await tx
        .update(studentCards)
        .set({ status: "active", retiredReason: null, retiredAt: null })
        .where(
          and(
            eq(studentCards.centerId, cleanup.centerId),
            eq(studentCards.status, "retired"),
            eq(studentCards.retiredReason, "term"),
            inArray(studentCards.studentId, studentsOf(tx, cleanup.id)),
          ),
        );
      for (const logins of loginsOf(tx, cleanup.id)) await liftTermCleanupBans(tx, logins);
      await tx.update(students).set({ cleanupId: null }).where(eq(students.cleanupId, cleanup.id));
      await tx.update(parents).set({ cleanupId: null }).where(eq(parents.cleanupId, cleanup.id));
      await tx
        .update(termCleanups)
        .set({ undoneAt: now, undoneBy: actor.userId })
        .where(eq(termCleanups.id, cleanup.id));
      await recordActivity(tx, {
        actor,
        centerId: cleanup.centerId,
        action: "term_cleanup.undo",
        entity: "term_cleanup",
        entityId: cleanup.id,
        details: { counts: storedCounts(cleanup.counts) },
      });
    });
  } catch (err) {
    // A desk added a parent with one of the phones between the check and the update: the
    // partial unique index refused it. Report it the same way, with the phones read again.
    const info = pgErrorInfo(err);
    if (info?.code === "23505" && info.constraint === "parents_center_phone_unique" && centerOfCleanup) {
      throw new CleanupClashError(await clashingPhones(db, centerOfCleanup, cleanupId));
    }
    throw err;
  }
}

/**
 * True for a clean-up the purge has not erased yet: it leaves one `term_cleanup.purge` row.
 * The marker queries name the entity too, so `activity_log_entity_idx` serves them.
 */
const notPurged = (): SQL => sql`not exists (
  select 1 from ${activityLog}
  where ${activityLog.entity} = 'term_cleanup' and ${activityLog.entityId} = ${termCleanups.id}::text
    and ${activityLog.action} = 'term_cleanup.purge'
)`;

/** True when the purge job has already erased `cleanupId` (its activity row exists). */
async function isPurged(ex: Executor, cleanupId: string): Promise<boolean> {
  const [row] = await ex
    .select({ id: activityLog.id })
    .from(activityLog)
    .where(
      and(
        eq(activityLog.entity, "term_cleanup"),
        eq(activityLog.entityId, cleanupId),
        eq(activityLog.action, "term_cleanup.purge"),
      ),
    )
    .limit(1);
  return row !== undefined;
}

/**
 * System job (no actor), run by the purge cron and script: erases every clean-up whose undo
 * window has ended and that was not undone, each in its own transaction. Its students' cards
 * keep their rows, retired with the student link nulled; its enrolments, students, parents
 * and their logins (sessions and accounts cascade) are deleted. Leaves one `term_cleanup.purge`
 * row per clean-up; running it again does nothing. A clean-up that fails is logged, rolled
 * back and counted in `failed`; the others still run, and the next run tries it again.
 */
export async function purgeTermCleanups(
  db: Db,
  now: Date = new Date(),
): Promise<{ purged: number; failed: number }> {
  const due = and(isNull(termCleanups.undoneAt), lte(termCleanups.purgeAfter, now), notPurged())!;
  const rows = await db
    .select({ id: termCleanups.id })
    .from(termCleanups)
    .where(due)
    .orderBy(asc(termCleanups.purgeAfter));
  let purged = 0;
  let failed = 0;
  for (const { id } of rows) {
    try {
      if (await purgeOne(db, id, due, now)) purged++;
    } catch (err) {
      failed++;
      logServerError(`term clean-up purge ${id}`, err);
    }
  }
  return { purged, failed };
}

/**
 * Erases one due clean-up in its own transaction; false when it was no longer due. Activity
 * rows about its students, parents and their logins stay, without names or usernames.
 */
async function purgeOne(db: Db, id: string, due: SQL, now: Date): Promise<boolean> {
  return db.transaction(async (tx) => {
    // Re-check under a lock: an undo or a concurrent run may have got there first.
    const [cleanup] = await tx
      .select({ id: termCleanups.id, centerId: termCleanups.centerId })
      .from(termCleanups)
      .where(and(eq(termCleanups.id, id), due))
      .for("update");
    if (!cleanup) return false;
    // A run that waited on that lock re-evaluated `due` with its old snapshot, so the other
    // run's purge row was invisible to it. Under READ COMMITTED this separate statement
    // takes a fresh snapshot and sees it, so a clean-up is never purged (or logged) twice.
    if (await isPurged(tx, cleanup.id)) return false;
    const ids = studentsOf(tx, cleanup.id);
    const [studentLogins, parentLogins] = loginsOf(tx, cleanup.id);

    // The log outlives the people: their rows, ids and actions stay, their names and usernames go.
    await tx
      .update(activityLog)
      .set({ details: sql`${activityLog.details} - 'name' - 'username'` })
      .where(
        or(
          and(
            eq(activityLog.entity, "student"),
            sql`${activityLog.entityId} in (select ${students.id}::text from ${students} where ${students.cleanupId} = ${cleanup.id})`,
          ),
          and(
            eq(activityLog.entity, "parent"),
            sql`${activityLog.entityId} in (select ${parents.id}::text from ${parents} where ${parents.cleanupId} = ${cleanup.id})`,
          ),
          and(
            eq(activityLog.entity, "account"),
            or(inArray(activityLog.entityId, studentLogins), inArray(activityLog.entityId, parentLogins)),
          ),
        ),
      );

    // No card of a hidden student can be active; if one ever were, retire it so the link can go.
    await tx
      .update(studentCards)
      .set({ status: "retired", retiredReason: "term", retiredAt: now })
      .where(and(eq(studentCards.status, "active"), inArray(studentCards.studentId, ids)));
    const cards = await tx
      .update(studentCards)
      .set({ studentId: null })
      .where(inArray(studentCards.studentId, ids))
      .returning({ id: studentCards.id });

    // Logins first (their students' and parents' links set null); sessions and accounts cascade.
    const logins = await tx
      .delete(user)
      .where(
        and(
          inArray(user.role, ["student", "parent"]),
          or(inArray(user.id, studentLogins), inArray(user.id, parentLogins)),
        ),
      )
      .returning({ id: user.id });
    const enrolled = await tx
      .delete(enrollments)
      .where(inArray(enrollments.studentId, ids))
      .returning({ id: enrollments.id });
    const goneStudents = await tx
      .delete(students)
      .where(eq(students.cleanupId, cleanup.id))
      .returning({ id: students.id });
    const goneParents = await tx
      .delete(parents)
      .where(eq(parents.cleanupId, cleanup.id))
      .returning({ id: parents.id });

    await recordActivity(tx, {
      actor: null,
      centerId: cleanup.centerId,
      action: "term_cleanup.purge",
      entity: "term_cleanup",
      entityId: cleanup.id,
      details: {
        counts: {
          students: goneStudents.length,
          parents: goneParents.length,
          enrollments: enrolled.length,
          cards: cards.length,
          logins: logins.length,
        },
      },
    });
    return true;
  });
}

// ---- Export (taken before a clean-up starts) ----

export type ExportStudent = {
  code: string;
  fullName: string;
  level: { name: string; nameEn: string | null };
  groups: GroupNameParts[];
  parentName: string;
  parentPhone: string;
  parentPhone2: string | null;
  phone: string | null;
  /** `deleted`: soft-deleted, still in the branch until a clean-up erases it. */
  status: "active" | "inactive" | "deleted";
  /** «عليه» and «رصيد», in piasters. */
  owes: number;
  credit: number;
};

/** `children` counts the family's students in the file (deleted ones too). */
export type ExportParent = { name: string; phone: string; phone2: string | null; children: number; deleted: boolean };

export type StudentsExport = {
  center: { code: string; name: string; nameEn: string | null };
  students: ExportStudent[];
  parents: ExportParent[];
};

/**
 * What the Excel export holds for branch `centerId` (`canRunTermCleanup`, the branch in
 * scope, else not found): every student and parent a clean-up would hide now, so the file
 * matches the clean-up's counts and keeps a copy of what the purge erases. Inactive and
 * soft-deleted rows are in it (marked); rows an earlier clean-up hid never are. Students
 * come with their open groups, parent and balances, parents with how many of those students
 * are theirs.
 */
export async function studentsExport(
  db: Db,
  actor: Actor,
  scope: CenterScope,
  centerId: string,
  now: Date = new Date(),
): Promise<StudentsExport> {
  requireCleanupRunner(actor);
  if (!isUuid(centerId)) throw new NotFoundError();
  const inScope = scope.kind === "one" ? scope.centerId === centerId : scope.centerIds.includes(centerId);
  if (!inScope) throw new NotFoundError();
  const [center] = await db
    .select({ code: centers.code, name: centers.name, nameEn: centers.nameEn })
    .from(centers)
    .where(and(eq(centers.id, centerId), isNull(centers.deletedAt)));
  if (!center) throw new NotFoundError();

  const ofBranch = and(eq(students.centerId, centerId), notHiddenStudent())!;
  const [studentRows, parentRows, open, balances] = await Promise.all([
    db
      .select({
        id: students.id,
        code: students.code,
        fullName: students.fullName,
        levelName: levels.name,
        levelNameEn: levels.nameEn,
        parentName: parents.name,
        parentPhone: parents.phone,
        parentPhone2: parents.phone2,
        phone: students.phone,
        status: students.status,
        deletedAt: students.deletedAt,
      })
      .from(students)
      .innerJoin(levels, and(eq(levels.id, students.levelId), eq(levels.centerId, students.centerId)))
      .innerJoin(parents, and(eq(parents.id, students.parentId), eq(parents.centerId, students.centerId)))
      .where(ofBranch)
      .orderBy(asc(students.fullName), asc(students.code)),
    db
      .select({
        name: parents.name,
        phone: parents.phone,
        phone2: parents.phone2,
        children: count(students.id),
        deletedAt: parents.deletedAt,
      })
      .from(parents)
      .leftJoin(
        students,
        and(eq(students.parentId, parents.id), eq(students.centerId, parents.centerId), notHiddenStudent()),
      )
      .where(and(eq(parents.centerId, centerId), notHiddenParent()))
      .groupBy(parents.id)
      .orderBy(asc(parents.name), asc(parents.phone)),
    enrollmentQuery(
      db,
      and(
        eq(enrollments.centerId, centerId),
        isNull(enrollments.endDate),
        inArray(enrollments.studentId, db.select({ id: students.id }).from(students).where(ofBranch)),
      )!,
    ).orderBy(asc(enrollments.startDate), asc(enrollments.id)),
    branchBalances(db, centerId, cairoDate(now)),
  ]);

  const groupsOf = new Map<string, GroupNameParts[]>();
  for (const e of open) {
    const list = groupsOf.get(e.studentId) ?? [];
    list.push(toGroupParts(e));
    groupsOf.set(e.studentId, list);
  }
  return {
    center,
    students: studentRows.map(({ id, levelName, levelNameEn, deletedAt, status, ...r }) => ({
      ...r,
      status: deletedAt ? "deleted" : status,
      level: { name: levelName, nameEn: levelNameEn },
      groups: groupsOf.get(id) ?? [],
      owes: balances.get(id)?.owes ?? 0,
      credit: balances.get(id)?.credit ?? 0,
    })),
    parents: parentRows.map(({ deletedAt, ...p }) => ({ ...p, deleted: deletedAt !== null })),
  };
}
