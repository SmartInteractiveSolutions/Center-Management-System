import { and, asc, desc, eq, inArray, isNull, or, sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import {
  centers,
  charges,
  enrollments,
  groups,
  levels,
  paymentRequirements,
  paymentRequirementStudents,
  students,
  subjects,
  teachers,
  type RequirementTarget,
} from "@/db/schema";
import type { Db, Executor } from "@/db/types";
import { cairoDate } from "@/lib/cairo-today";
import { ForbiddenError, NotFoundError, ValidationError } from "@/lib/errors";
import { groupDisplayName } from "@/lib/group-name";
import { canAny, requirePermission } from "@/lib/permissions";
import { recordActivity } from "../activity";
import type { Actor } from "../actor";
import { centerFilter, isUuid, requireWriteCenter, type CenterScope } from "../scope";
import { groupParts, isIsoDate, toGroupParts } from "../students/enrollments";
import { branchOptions, type GroupOption, type LevelOption } from "../students/student-reads";
import { notHiddenStudent } from "../students/visible";
import { parseInput } from "../validate";
import { amountSchema } from "./collect";
import { applyCredit, lockStudent, paidOf, statusOf, studentsWithCredit, type ChargeStatus } from "./ledger";

// One-off charges, «متطلبات الدفع» (spec 2026-12-14-payments-design §5.8). A required one
// charges everyone it is for at once, and those who join later until its due date; an optional
// one charges a student only once they are ticked.
//
// Locks, always in this order: the branch's row, then students (in id order), then the rest.
// - The branch's row is what keeps a join and a new requirement apart (ruling 19): whatever
//   lets a student join a target, or ticks one, holds it shared; creating, editing and deleting
//   a requirement take it exclusively. So a join either committed before the requirement reads
//   its target, and is charged there, or starts after it committed, and charges itself.
// - It comes before the students so that neither side waits for it while holding a student the
//   other needs. `FOR NO KEY UPDATE` doesn't block the branch's other work: its inserts only
//   take `FOR KEY SHARE` on that row.
// Taking money never touches the branch's lock: it meets these writes at the student's.

const TITLE_MAX = 80;
export const REQUIREMENT_STUDENTS_MAX = 500;

export type RequirementInput = {
  title: string;
  /** Piasters. */
  amount: number;
  optional: boolean;
  target:
    | { kind: "group"; groupId: string }
    | { kind: "level"; levelId: string }
    | { kind: "students"; studentIds: string[] };
  /** `YYYY-MM-DD` */
  dueDate: string;
};

/** What an edit form showed when it was opened. */
export type RequirementOpened = {
  title: string;
  /** Piasters. */
  amount: number;
  groupId: string | null;
  levelId: string | null;
  /** `YYYY-MM-DD` */
  dueDate: string;
};

export type RequirementRow = {
  id: string;
  title: string;
  /** Piasters. */
  amount: number;
  optional: boolean;
  target: RequirementTarget;
  /** The group's or the level's name (Arabic); for chosen students, how many. */
  targetLabel: string;
  /** `YYYY-MM-DD` */
  dueDate: string;
  branchName: string;
  branchNameEn: string | null;
  /** Students charged, those of them who paid it all, and the money collected (piasters). */
  counts: { charged: number; paid: number; collected: number };
};

/** Where a student stands; `notTicked` only for an optional one. */
export type RequirementState = ChargeStatus | "notTicked";

export type RequirementDetail = {
  requirement: RequirementRow & { groupId: string | null; levelId: string | null };
  /** By name. Piasters; `amount` is the student's own charge, or the price when not ticked. */
  students: {
    studentId: string;
    name: string;
    code: string;
    state: RequirementState;
    amount: number;
    paid: number;
  }[];
};

/** An optional requirement the collect screen offers the student («ضيف»). */
export type RequirementOffer = { requirementId: string; title: string; amount: number; dueDate: string };

// ---- Input ----

// Built when used: `collect.ts` and `enrollments.ts` import this file back.
const requirementSchema = (fewestStudents: number) =>
  z.object({
    title: z.string("required").trim().min(1, "required").max(TITLE_MAX, "tooLong"),
    amount: amountSchema,
    optional: z.boolean("invalid"),
    target: z.discriminatedUnion("kind", [
      z.object({ kind: z.literal("group"), groupId: z.string() }),
      z.object({ kind: z.literal("level"), levelId: z.string() }),
      z.object({ kind: z.literal("students"), studentIds: z.array(z.string()).min(fewestStudents, "required") }),
    ]),
    dueDate: z.string("invalidDate").refine(isIsoDate, "invalidDate"),
  });

const openedSchema = z.object({
  title: z.string(),
  amount: z.number(),
  groupId: z.string().nullable(),
  levelId: z.string().nullable(),
  dueDate: z.string(),
});

const refusedTarget = (code: "tooManyStudents" | "studentsInactive", params: { max: number } | { names: { list: string[] } }) =>
  new ValidationError("invalid", { target: { code, params } });

/** Checks the shape; a malformed id is not found, as another branch's is. An edit may choose nobody new. */
function parseRequirement(input: unknown, editing: boolean) {
  const d = parseInput(requirementSchema(editing ? 0 : 1), input, { maxLengths: { title: TITLE_MAX } });
  const chosen = d.target.kind === "students" ? [...new Set(d.target.studentIds)] : [];
  const groupId = d.target.kind === "group" ? d.target.groupId : null;
  const levelId = d.target.kind === "level" ? d.target.levelId : null;
  if (chosen.length > REQUIREMENT_STUDENTS_MAX) throw refusedTarget("tooManyStudents", { max: REQUIREMENT_STUDENTS_MAX });
  if (![...chosen, groupId, levelId].every((id) => id === null || isUuid(id))) throw new NotFoundError();
  const { title, amount, optional, dueDate } = d;
  return { title, amount, optional, dueDate, target: d.target.kind, groupId, levelId, chosen };
}

// ---- Locks ----

/** Holds the branch's requirements as they are until the transaction ends. Take it before any student. */
export async function holdRequirements(ex: Executor, centerId: string): Promise<void> {
  const [row] = await ex.select({ id: centers.id }).from(centers).where(eq(centers.id, centerId)).for("share");
  if (!row) throw new NotFoundError();
}

/** `holdRequirements` for the branch of a student of the scope; not found when there is none. */
export async function holdRequirementsOf(ex: Executor, scope: CenterScope, studentId: string): Promise<void> {
  if (!isUuid(studentId)) throw new NotFoundError();
  const [row] = await ex
    .select({ id: centers.id })
    .from(centers)
    .innerJoin(students, eq(students.centerId, centers.id))
    .where(and(eq(students.id, studentId), centerFilter(students.centerId, scope)))
    .for("share", { of: centers });
  if (!row) throw new NotFoundError();
}

/** Waits for the branch's joins and ticks under way, and keeps new ones out until the transaction ends. */
async function lockRequirements(ex: Executor, centerId: string): Promise<void> {
  const [row] = await ex.select({ id: centers.id }).from(centers).where(eq(centers.id, centerId)).for("no key update");
  if (!row) throw new NotFoundError();
}

/** Locks the branch's students that match any of `which`, in id order. */
async function lockStudents(ex: Executor, centerId: string, which: SQL[]) {
  if (which.length === 0) return [];
  return ex
    .select({
      id: students.id,
      name: students.fullName,
      status: students.status,
      deletedAt: students.deletedAt,
      cleanupId: students.cleanupId,
    })
    .from(students)
    .where(and(eq(students.centerId, centerId), or(...which)))
    .orderBy(asc(students.id))
    .for("update");
}

// ---- Who a requirement is for ----

const uuids = (ids: string[]) => sql`${`{${ids.join(",")}}`}::uuid[]`;

/**
 * Whether the row of `students` is one the row of `payment_requirements` is for, today: an
 * active student, not deleted or hidden, who has an enrolment in the group open today or
 * starting later (the end date is exclusive, and one that never ran doesn't count), is in the
 * level, or was chosen. Both tables must be in the query.
 */
function inTarget(today: string): SQL {
  const r = paymentRequirements;
  return sql`(${students.centerId} = ${r.centerId} AND ${students.status} = 'active'
    AND ${students.deletedAt} IS NULL AND ${students.cleanupId} IS NULL AND (
      (${r.target} = 'level' AND ${students.levelId} = ${r.levelId})
      OR (${r.target} = 'group' AND EXISTS (
        SELECT 1 FROM ${enrollments}
        WHERE ${enrollments.studentId} = ${students.id} AND ${enrollments.centerId} = ${r.centerId}
          AND ${enrollments.groupId} = ${r.groupId}
          AND (${enrollments.endDate} IS NULL
            OR (${enrollments.endDate} > ${today}::date AND ${enrollments.endDate} > ${enrollments.startDate}))))
      OR (${r.target} = 'students' AND EXISTS (
        SELECT 1 FROM ${paymentRequirementStudents}
        WHERE ${paymentRequirementStudents.requirementId} = ${r.id}
          AND ${paymentRequirementStudents.studentId} = ${students.id}))))`;
}

/** The students requirement `id` is for, as a condition on `students`. */
const targetOf = (id: string, today: string) =>
  sql`EXISTS (SELECT 1 FROM ${paymentRequirements} WHERE ${paymentRequirements.id} = ${id}::uuid AND ${inTarget(today)})`;

/** The students charged for requirement `id`, as a condition on `students`. */
const chargedFor = (id: string) =>
  sql`EXISTS (SELECT 1 FROM ${charges} WHERE ${charges.requirementId} = ${id}::uuid AND ${charges.studentId} = ${students.id})`;

/**
 * Charges `studentIds` (locked by the caller) for the requirements that match `which`, each only
 * if it is for them and they don't have it yet, in one statement, then pays the new charges from
 * their credit. Returns who was charged.
 */
async function charge(
  ex: Executor,
  centerId: string,
  studentIds: string[],
  which: SQL,
  today: string,
  createdBy: string | null,
): Promise<string[]> {
  if (studentIds.length === 0) return [];
  const r = paymentRequirements;
  // Both drivers (Neon, PGlite) answer a raw statement with `{ rows }`.
  const { rows } = (await ex.execute(sql`
    INSERT INTO ${charges} (center_id, student_id, kind, requirement_id, amount, due_date, created_by)
    SELECT ${r.centerId}, ${students.id}, 'requirement', ${r.id}, ${r.amount}, ${r.dueDate}, ${createdBy}::text
    FROM ${r} JOIN ${students} ON ${inTarget(today)}
    WHERE ${r.centerId} = ${centerId}::uuid AND ${students.id} = ANY(${uuids(studentIds)}) AND ${which}
    ON CONFLICT (requirement_id, student_id) DO NOTHING
    RETURNING student_id
  `)) as unknown as { rows: { student_id: string }[] };
  const charged = rows.map((row) => row.student_id);
  await spendCredit(ex, centerId, charged);
  return charged;
}

/** Applies the credit of those of `studentIds` (locked) who have any. */
async function spendCredit(ex: Executor, centerId: string, studentIds: string[]): Promise<void> {
  for (const id of await studentsWithCredit(ex, centerId, studentIds)) await applyCredit(ex, centerId, id);
}

/**
 * Charges a student who just joined a group or a level for its required requirements still due
 * today or later (§5.8). Runs in the join's transaction, after the join is written: the caller
 * took `holdRequirements` first, then the student's lock. Not logged, like monthly fees: the
 * rules reproduce it. Returns how many charges were created.
 */
export async function chargeRequirementsOnJoin(
  ex: Executor,
  centerId: string,
  studentId: string,
  today: string,
  joined: { groupId?: string; levelId?: string },
): Promise<number> {
  const r = paymentRequirements;
  const targets: SQL[] = [];
  if (joined.groupId) targets.push(eq(r.groupId, joined.groupId));
  if (joined.levelId) targets.push(eq(r.levelId, joined.levelId));
  if (targets.length === 0) return 0;
  const which = and(eq(r.optional, false), sql`${r.dueDate} >= ${today}::date`, or(...targets))!;
  return (await charge(ex, centerId, [studentId], which, today, null)).length;
}

// ---- Create, edit, delete ----

/** The group or level must be one of the branch's; anything else is not found. */
async function assertTarget(ex: Executor, centerId: string, d: { groupId: string | null; levelId: string | null }) {
  const table = d.groupId !== null ? groups : levels;
  const id = d.groupId ?? d.levelId;
  if (id === null) return;
  const [row] = await ex.select({ id: table.id }).from(table).where(and(eq(table.id, id), eq(table.centerId, centerId)));
  if (!row) throw new NotFoundError();
}

/** Writes the newly chosen students, all locked: each must be the branch's, shown and active. */
async function addChosen(
  ex: Executor,
  centerId: string,
  requirementId: string,
  chosen: string[],
  locked: Awaited<ReturnType<typeof lockStudents>>,
) {
  if (chosen.length === 0) return;
  const byId = new Map(locked.map((s) => [s.id, s]));
  const found = chosen.flatMap((id) => byId.get(id) ?? []);
  if (found.length < chosen.length || found.some((s) => s.deletedAt !== null || s.cleanupId !== null)) {
    throw new NotFoundError();
  }
  const inactive = found.filter((s) => s.status !== "active");
  if (inactive.length > 0) throw refusedTarget("studentsInactive", { names: { list: inactive.map((s) => s.name) } });
  await ex
    .insert(paymentRequirementStudents)
    .values(chosen.map((studentId) => ({ centerId, requirementId, studentId })));
}

/** A requirement of the branch; not found otherwise. */
async function loadRequirement(ex: Executor, centerId: string, id: string) {
  if (!isUuid(id)) throw new NotFoundError();
  const [row] = await ex
    .select()
    .from(paymentRequirements)
    .where(and(eq(paymentRequirements.id, id), eq(paymentRequirements.centerId, centerId)));
  if (!row) throw new NotFoundError();
  return row;
}

/**
 * Creates a requirement (`payments.edit`, one branch). Required: everyone it is for is charged
 * at once and their credit pays it; `charged` says how many. Optional: nobody yet.
 */
export async function createRequirement(
  db: Db,
  actor: Actor,
  scope: CenterScope,
  input: RequirementInput,
  now: Date = new Date(),
): Promise<{ id: string; charged: number }> {
  requirePermission(actor, "payments.edit");
  const centerId = requireWriteCenter(scope);
  const { chosen, ...d } = parseRequirement(input, false);
  const today = cairoDate(now);
  return db.transaction(async (tx) => {
    await lockRequirements(tx, centerId);
    await assertTarget(tx, centerId, d);
    const [{ id }] = await tx
      .insert(paymentRequirements)
      .values({ centerId, ...d, createdBy: actor.userId })
      .returning({ id: paymentRequirements.id });
    const which: SQL[] = [];
    if (chosen.length > 0) which.push(inArray(students.id, chosen));
    else if (!d.optional) which.push(targetOf(id, today));
    const locked = await lockStudents(tx, centerId, which);
    await addChosen(tx, centerId, id, chosen, locked);
    // A new statement, so it sees what was committed while the locks were waited for.
    const charged = d.optional
      ? []
      : await charge(tx, centerId, locked.map((s) => s.id), eq(paymentRequirements.id, id), today, actor.userId);
    await recordActivity(tx, {
      actor,
      centerId,
      action: "requirement.create",
      entity: "requirement",
      entityId: id,
      details: { ...d, ...(chosen.length > 0 && { students: chosen.length }), charged: charged.length },
    });
    return { id, charged: charged.length };
  });
}

/**
 * Edits a requirement (`payments.edit`, one branch), §5.8. The kind of target (`targetKind`) and
 * whether it is optional (`optionalFixed`) never change. The title and the due date follow to
 * every charge; a new amount only to charges with nothing paid, not forgiven and never changed for
 * that student alone (`adjustCharge`), and raising one spends the student's credit. Another group
 * or level, or newly chosen students, adds to the target: a required one charges the new students,
 * and nobody's charge is removed (a chosen student left out of the input stays chosen). Nothing
 * changed: nothing is logged.
 *
 * `opened` is what the form showed when it was opened. The form sends every field, so when the
 * title, amount, group, level or due date was saved differently since, it is refused
 * (`requirementChanged`) rather than put the old ones back. Chosen students need no such check:
 * they are only ever added.
 */
export async function updateRequirement(
  db: Db,
  actor: Actor,
  scope: CenterScope,
  id: string,
  input: RequirementInput,
  opened: RequirementOpened,
  now: Date = new Date(),
): Promise<void> {
  requirePermission(actor, "payments.edit");
  const centerId = requireWriteCenter(scope);
  const { chosen, ...d } = parseRequirement(input, true);
  const seen = parseInput(openedSchema, opened);
  const today = cairoDate(now);
  await db.transaction(async (tx) => {
    await lockRequirements(tx, centerId);
    const old = await loadRequirement(tx, centerId, id);
    if (d.target !== old.target) throw new ValidationError("targetKind");
    if (d.optional !== old.optional) throw new ValidationError("optionalFixed");

    const already =
      chosen.length === 0
        ? []
        : await tx
            .select({ id: paymentRequirementStudents.studentId })
            .from(paymentRequirementStudents)
            .where(eq(paymentRequirementStudents.requirementId, id));
    const known = new Set(already.map((s) => s.id));
    const added = chosen.filter((s) => !known.has(s));
    if (added.length > 0 && known.size + added.length > REQUIREMENT_STUDENTS_MAX) {
      throw refusedTarget("tooManyStudents", { max: REQUIREMENT_STUDENTS_MAX });
    }
    const moved = d.groupId !== old.groupId || d.levelId !== old.levelId;
    const repriced = d.amount !== old.amount;
    const redated = d.dueDate !== old.dueDate;
    if (!moved && !repriced && !redated && added.length === 0 && d.title === old.title) return;
    const fields = ["title", "amount", "groupId", "levelId", "dueDate"] as const;
    if (fields.some((k) => seen[k] !== old[k])) throw new ValidationError("requirementChanged");

    if (moved) await assertTarget(tx, centerId, d);
    await tx
      .update(paymentRequirements)
      .set({ ...d, updatedAt: now })
      .where(and(eq(paymentRequirements.id, id), eq(paymentRequirements.centerId, centerId)));

    // Every student this may write to, locked in one go.
    const which: SQL[] = [];
    if (repriced || redated) which.push(chargedFor(id));
    if (added.length > 0) which.push(inArray(students.id, added));
    if (moved && !d.optional) which.push(targetOf(id, today));
    const locked = await lockStudents(tx, centerId, which);
    await addChosen(tx, centerId, id, added, locked);

    const ofThis = and(eq(charges.requirementId, id), eq(charges.centerId, centerId));
    if (redated) await tx.update(charges).set({ dueDate: d.dueDate }).where(ofThis);
    const unpaid = repriced
      ? await tx
          .select({ id: charges.id, studentId: charges.studentId, amount: charges.amount })
          .from(charges)
          .where(
            and(
              ofThis,
              eq(charges.adjusted, false),
              isNull(charges.waivedAt),
              sql`${charges.amount} <> ${d.amount} AND ${paidOf("charges")} = 0`,
            ),
          )
      : [];
    if (unpaid.length > 0) {
      await tx
        .update(charges)
        .set({ amount: d.amount })
        .where(and(ofThis, inArray(charges.id, unpaid.map((c) => c.id))));
      await spendCredit(tx, centerId, unpaid.filter((c) => c.amount < d.amount).map((c) => c.studentId));
    }

    const joining = d.optional ? [] : moved ? locked.map((s) => s.id) : added;
    const charged = await charge(tx, centerId, joining, eq(paymentRequirements.id, id), today, actor.userId);
    await recordActivity(tx, {
      actor,
      centerId,
      action: "requirement.update",
      entity: "requirement",
      entityId: id,
      details: {
        title: d.title,
        ...(d.title !== old.title && { titleFrom: old.title }),
        ...(repriced && { from: old.amount, to: d.amount, repriced: unpaid.length }),
        ...(redated && { dueFrom: old.dueDate, dueTo: d.dueDate }),
        ...(moved && { groupId: d.groupId, levelId: d.levelId }),
        ...(added.length > 0 && { students: added.length }),
        charged: charged.length,
      },
    });
  });
}

/**
 * Any allocation on the charge, a cancelled receipt's too: deleting the charge would take the
 * rows that receipt still prints. Names written out: Drizzle drops the table's name from a
 * one-table select's fields, and `id` would then be the allocation's.
 */
const hasMoney = sql<boolean>`EXISTS (SELECT 1 FROM payment_allocations pa WHERE pa.charge_id = charges.id)`;

/**
 * Deletes a requirement and its charges (`payments.edit`, one branch). Refused with
 * `hasPayments` once money was ever put on one of them. Logs how many charges went, and how
 * many of those had been forgiven.
 */
export async function deleteRequirement(db: Db, actor: Actor, scope: CenterScope, id: string): Promise<void> {
  requirePermission(actor, "payments.edit");
  const centerId = requireWriteCenter(scope);
  await db.transaction(async (tx) => {
    await lockRequirements(tx, centerId);
    const r = await loadRequirement(tx, centerId, id);
    // Money arrives under the student's lock: with all of them held, none can arrive now.
    await lockStudents(tx, centerId, [chargedFor(id)]);
    const ofThis = and(eq(charges.requirementId, id), eq(charges.centerId, centerId));
    const [paid] = await tx.select({ id: charges.id }).from(charges).where(and(ofThis, hasMoney)).limit(1);
    if (paid) throw new ValidationError("hasPayments");
    const gone = await tx.delete(charges).where(ofThis).returning({ waivedAt: charges.waivedAt });
    await tx
      .delete(paymentRequirements)
      .where(and(eq(paymentRequirements.id, id), eq(paymentRequirements.centerId, centerId)));
    await recordActivity(tx, {
      actor,
      centerId,
      action: "requirement.delete",
      entity: "requirement",
      entityId: id,
      details: {
        title: r.title,
        amount: r.amount,
        charges: gone.length,
        forgiven: gone.filter((c) => c.waivedAt !== null).length,
      },
    });
  });
}

// ---- Optional: tick and untick ----

/** The optional requirement and its student, locked, for a tick or an untick; a hidden student is not found. */
async function lockTick(tx: Executor, centerId: string, requirementId: string, studentId: string) {
  await holdRequirements(tx, centerId);
  const r = await loadRequirement(tx, centerId, requirementId);
  if (!r.optional) throw new ValidationError("notOptional");
  const student = await lockStudent(tx, centerId, studentId);
  if (student.hidden) throw new NotFoundError();
  const [c] = await tx
    .select({ id: charges.id, amount: charges.amount, waived: sql<boolean>`${charges.waivedAt} IS NOT NULL`, hasMoney })
    .from(charges)
    .where(
      and(eq(charges.requirementId, requirementId), eq(charges.studentId, studentId), eq(charges.centerId, centerId)),
    );
  return { r, student, charge: c ?? null };
}

async function recordTick(
  tx: Executor,
  actor: Actor,
  centerId: string,
  action: "requirement.optIn" | "requirement.optOut",
  studentId: string,
  r: { id: string; title: string },
  amount: number,
) {
  const [s] = await tx
    .select({ code: students.code })
    .from(students)
    .where(and(eq(students.id, studentId), eq(students.centerId, centerId)));
  await recordActivity(tx, {
    actor,
    centerId,
    action,
    entity: "student",
    entityId: studentId,
    details: { code: s?.code ?? null, requirementId: r.id, title: r.title, amount },
  });
}

/**
 * Ticks a student into an optional requirement (`payments.add` from the collect screen, or
 * `payments.edit`; one branch): charges them and spends their credit on it. Already ticked,
 * forgiven or not: nothing changes. A required one is `notOptional`; a student it isn't for is
 * `notInTarget`; a deleted or hidden one is not found.
 */
export async function optIn(
  db: Db,
  actor: Actor,
  scope: CenterScope,
  requirementId: string,
  studentId: string,
  now: Date = new Date(),
): Promise<void> {
  if (!canAny(actor, ["payments.add", "payments.edit"])) throw new ForbiddenError();
  const centerId = requireWriteCenter(scope);
  await db.transaction(async (tx) => {
    const t = await lockTick(tx, centerId, requirementId, studentId);
    if (t.student.deletedAt !== null) throw new NotFoundError();
    if (t.charge) return;
    const which = eq(paymentRequirements.id, requirementId);
    const charged = await charge(tx, centerId, [studentId], which, cairoDate(now), actor.userId);
    if (charged.length === 0) throw new ValidationError("notInTarget");
    await recordTick(tx, actor, centerId, "requirement.optIn", studentId, t.r, t.r.amount);
  });
}

/**
 * Unticks a student (`payments.edit`, one branch) by deleting their charge. Refused with
 * `hasPayments` once money was ever put on it, and with `alreadyWaived` when it was forgiven, so
 * a forgiveness is never erased. Not ticked: nothing changes. A student who has left the target
 * can still be unticked.
 */
export async function optOut(
  db: Db,
  actor: Actor,
  scope: CenterScope,
  requirementId: string,
  studentId: string,
): Promise<void> {
  requirePermission(actor, "payments.edit");
  const centerId = requireWriteCenter(scope);
  await db.transaction(async (tx) => {
    const { r, charge: c } = await lockTick(tx, centerId, requirementId, studentId);
    if (!c) return;
    if (c.hasMoney) throw new ValidationError("hasPayments");
    if (c.waived) throw new ValidationError("alreadyWaived");
    await tx.delete(charges).where(and(eq(charges.id, c.id), eq(charges.centerId, centerId)));
    await recordTick(tx, actor, centerId, "requirement.optOut", studentId, r, c.amount);
  });
}

/** The optional requirements for a student that they aren't ticked into, soonest due first. No permission check. */
export async function offersFor(
  ex: Executor,
  centerId: string,
  studentId: string,
  today: string,
): Promise<RequirementOffer[]> {
  const r = paymentRequirements;
  return ex
    .select({ requirementId: r.id, title: r.title, amount: r.amount, dueDate: r.dueDate })
    .from(r)
    .innerJoin(students, inTarget(today))
    .where(
      and(
        eq(r.centerId, centerId),
        eq(r.optional, true),
        eq(students.id, studentId),
        sql`NOT EXISTS (SELECT 1 FROM ${charges} WHERE ${charges.requirementId} = ${r.id} AND ${charges.studentId} = ${students.id})`,
      ),
    )
    .orderBy(asc(r.dueDate), asc(r.createdAt), asc(r.id));
}

// ---- Reads ----

/** Requirements with their target's name and their counts, newest first; students hidden by a clean-up don't count. */
async function requirementRows(ex: Executor, where: SQL): Promise<RequirementDetail["requirement"][]> {
  const r = paymentRequirements;
  const rows = await ex
    .select({
      id: r.id,
      title: r.title,
      amount: r.amount,
      optional: r.optional,
      target: r.target,
      groupId: r.groupId,
      levelId: r.levelId,
      dueDate: r.dueDate,
      branchName: centers.name,
      branchNameEn: centers.nameEn,
      chosen: sql<number>`(SELECT count(*) FROM ${paymentRequirementStudents}
        JOIN ${students} ON ${students.id} = ${paymentRequirementStudents.studentId} AND ${students.cleanupId} IS NULL
        WHERE ${paymentRequirementStudents.requirementId} = ${r.id})`.mapWith(Number),
      ...groupParts,
    })
    .from(r)
    .innerJoin(centers, eq(centers.id, r.centerId))
    .leftJoin(groups, and(eq(groups.id, r.groupId), eq(groups.centerId, r.centerId)))
    // The group's level, or the level itself.
    .leftJoin(
      levels,
      and(sql`${levels.id} = COALESCE(${groups.levelId}, ${r.levelId})`, eq(levels.centerId, r.centerId)),
    )
    .leftJoin(subjects, and(eq(subjects.id, groups.subjectId), eq(subjects.centerId, groups.centerId)))
    .leftJoin(teachers, and(eq(teachers.id, groups.teacherId), eq(teachers.centerId, groups.centerId)))
    .where(where)
    .orderBy(desc(r.createdAt), desc(r.id));
  if (rows.length === 0) return [];

  const counted = (await ex.execute(sql`
    SELECT c.requirement_id AS id, count(*) AS charged, COALESCE(SUM(c.paid), 0) AS collected,
      count(*) FILTER (WHERE c.waived_at IS NULL AND c.paid >= c.amount) AS paid
    FROM (
      SELECT ${charges.requirementId}, ${charges.waivedAt}, ${charges.amount}, ${paidOf("charges")} AS paid
      FROM ${charges}
      JOIN ${students} ON ${students.id} = ${charges.studentId} AND ${students.cleanupId} IS NULL
      WHERE ${charges.requirementId} = ANY(${uuids(rows.map((x) => x.id))})
    ) c
    GROUP BY c.requirement_id
  `)) as unknown as { rows: { id: string; charged: string; paid: string; collected: string }[] };
  const counts = new Map(
    counted.rows.map((c) => [c.id, { charged: Number(c.charged), paid: Number(c.paid), collected: Number(c.collected) }]),
  );

  return rows.map((x) => {
    const { levelName, subjectName, teacherName, startTime, weekdays } = x;
    const inGroup =
      levelName !== null && subjectName !== null && teacherName !== null && startTime !== null && weekdays !== null;
    const targetLabel =
      x.target === "students"
        ? String(x.chosen)
        : inGroup
          ? groupDisplayName(toGroupParts({ ...x, levelName, subjectName, teacherName, startTime, weekdays }), "ar")
          : (levelName ?? "");
    return {
      id: x.id,
      title: x.title,
      amount: x.amount,
      optional: x.optional,
      target: x.target,
      targetLabel,
      groupId: x.groupId,
      levelId: x.levelId,
      dueDate: x.dueDate,
      branchName: x.branchName,
      branchNameEn: x.branchNameEn,
      counts: counts.get(x.id) ?? { charged: 0, paid: 0, collected: 0 },
    };
  });
}

/** The scope's requirements, newest first (`payments.view`); "All branches" lists every branch's. */
export async function listRequirements(db: Db, actor: Actor, scope: CenterScope): Promise<RequirementRow[]> {
  requirePermission(actor, "payments.view");
  return requirementRows(db, centerFilter(paymentRequirements.centerId, scope));
}

/**
 * One requirement and its students (`payments.view`): everyone charged, and for an optional one
 * also those it is for who aren't ticked. Students hidden by a clean-up are left out; another
 * branch's requirement is not found.
 */
export async function getRequirement(
  db: Db,
  actor: Actor,
  scope: CenterScope,
  id: string,
  now: Date = new Date(),
): Promise<RequirementDetail> {
  requirePermission(actor, "payments.view");
  if (!isUuid(id)) throw new NotFoundError();
  const r = paymentRequirements;
  const [requirement] = await requirementRows(db, and(eq(r.id, id), centerFilter(r.centerId, scope))!);
  if (!requirement) throw new NotFoundError();
  const rows = await db
    .select({
      studentId: students.id,
      name: students.fullName,
      code: students.code,
      chargeId: charges.id,
      amount: charges.amount,
      waived: sql<boolean>`${charges.waivedAt} IS NOT NULL`,
      paid: sql<number>`${paidOf("charges")}`.mapWith(Number),
    })
    .from(r)
    .innerJoin(students, eq(students.centerId, r.centerId))
    .leftJoin(charges, and(eq(charges.requirementId, r.id), eq(charges.studentId, students.id)))
    .where(
      and(
        eq(r.id, id),
        notHiddenStudent(),
        sql`(${charges.id} IS NOT NULL OR (${r.optional} AND ${inTarget(cairoDate(now))}))`,
      ),
    )
    .orderBy(asc(students.fullName), asc(students.code));
  return {
    requirement,
    students: rows.map(({ chargeId, waived, amount, ...s }) => ({
      ...s,
      amount: amount ?? requirement.amount,
      state: chargeId === null || amount === null ? "notTicked" : statusOf(waived, amount, s.paid),
    })),
  };
}

/** The branch's groups (stopped ones marked) and levels, for the create and edit forms (`payments.edit`). */
export async function requirementOptions(
  db: Db,
  actor: Actor,
  scope: CenterScope,
): Promise<{ levels: LevelOption[]; groups: GroupOption[] }> {
  requirePermission(actor, "payments.edit");
  const o = await branchOptions(db, requireWriteCenter(scope));
  return { levels: o.levels, groups: o.groups.map(({ id, levelId, active, group }) => ({ id, levelId, active, group })) };
}
