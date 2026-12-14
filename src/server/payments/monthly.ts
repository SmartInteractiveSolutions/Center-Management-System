import { and, asc, eq, isNull, sql, type SQL } from "drizzle-orm";
import { centers, charges, enrollments, students } from "@/db/schema";
import type { Db, Executor } from "@/db/types";
import ar from "@/i18n/dictionaries/ar.json";
import { cairoDate } from "@/lib/cairo-today";
import { periodBounds, periodDueDate, periodOf } from "@/lib/payments/period";
import { recordActivity } from "../activity";
import { applyCredit, paidOf } from "./ledger";

// Monthly fees (spec 2026-12-14-payments-design §5.4). A charge is created per eligible
// enrolment and month, idempotently (unique enrolment + period), and the student's credit
// pays it at once. The amount is a snapshot: later changes to fees, pauses or states never
// edit an existing charge. Automatic creation is not logged (the rules reproduce it).

/**
 * The reason written on a fee forgiven because its enrolment never ran. Stored as data, like a
 * typed reason, in Arabic (the centre's language), from the Arabic dictionary.
 */
export const NEVER_RAN_REASON: string = ar.payments.neverRanReason;

/**
 * Creates `period`'s fee for every eligible enrolment (narrowed to a branch, a student or an
 * enrolment when given) and pays it from the student's credit. Run it in a transaction:
 * 1. Locks, `FOR UPDATE` in id order, every student with an enrolment that could qualify
 *    (it overlaps the month and isn't empty), so every money write below is under the
 *    student's lock, as everywhere else. A caller already holding the lock keeps it.
 * 2. One `INSERT … SELECT … ON CONFLICT DO NOTHING` for the locked students only. It is a new
 *    statement, so (READ COMMITTED) it sees what desks committed while it waited for locks.
 * 3. Applies credit for each student charged.
 * Eligible when all hold:
 * - the enrolment overlaps the month: starts on or before its last day, and has no end or
 *   ends after its 1st (the end date is exclusive);
 * - it isn't empty: an enrolment ended on its start date never ran and is never charged;
 * - its fee (the override, else the group's) is above 0;
 * - the student is active, not deleted and not hidden by a clean-up;
 * - the group is active and not paused for the month.
 */
export async function ensureMonthlyCharges(
  ex: Executor,
  opts: { period: string; centerId?: string; studentId?: string; enrollmentId?: string },
): Promise<{ created: number }> {
  const { first, last } = periodBounds(opts.period);
  const due = periodDueDate(opts.period);
  const filters: SQL[] = [];
  if (opts.centerId !== undefined) filters.push(sql` AND e.center_id = ${opts.centerId}::uuid`);
  if (opts.studentId !== undefined) filters.push(sql` AND e.student_id = ${opts.studentId}::uuid`);
  if (opts.enrollmentId !== undefined) filters.push(sql` AND e.id = ${opts.enrollmentId}::uuid`);
  const overlaps = sql`e.start_date <= ${last}::date
      AND (e.end_date IS NULL OR e.end_date > ${first}::date)
      AND (e.end_date IS NULL OR e.end_date > e.start_date)${sql.join(filters)}`;

  // Both drivers (Neon, PGlite) answer a raw statement with `{ rows }`.
  const locked = (
    (await ex.execute(sql`
      SELECT s.id FROM ${students} s
      WHERE EXISTS (
        SELECT 1 FROM ${enrollments} e
        WHERE e.student_id = s.id AND e.center_id = s.center_id AND ${overlaps}
      )
      ORDER BY s.id
      FOR UPDATE
    `)) as unknown as { rows: { id: string }[] }
  ).rows.map((r) => r.id);
  if (locked.length === 0) return { created: 0 };

  const created = (
    (await ex.execute(sql`
      INSERT INTO ${charges} (center_id, student_id, kind, enrollment_id, period, amount, due_date)
      SELECT e.center_id, e.student_id, 'monthly', e.id, ${opts.period}::text,
        COALESCE(e.monthly_fee_override, g.monthly_fee), ${due}::date
      FROM ${enrollments} e
      JOIN groups g ON g.id = e.group_id AND g.center_id = e.center_id
      JOIN ${students} s ON s.id = e.student_id AND s.center_id = e.center_id
      WHERE ${overlaps}
        AND e.student_id = ANY(${`{${locked.join(",")}}`}::uuid[])
        AND COALESCE(e.monthly_fee_override, g.monthly_fee) > 0
        AND s.status = 'active' AND s.deleted_at IS NULL AND s.cleanup_id IS NULL
        AND g.active
        AND NOT EXISTS (
          SELECT 1 FROM group_pauses gp
          WHERE gp.group_id = g.id AND gp.center_id = g.center_id
            AND ${opts.period}::text BETWEEN gp.from_month AND gp.to_month
        )
      ON CONFLICT (enrollment_id, period) DO NOTHING
      RETURNING student_id, center_id
    `)) as unknown as { rows: { student_id: string; center_id: string }[] }
  ).rows;

  // Every student charged is already locked (step 1): apply their credit.
  const charged = new Map<string, { studentId: string; centerId: string }>();
  for (const r of created) charged.set(`${r.center_id}:${r.student_id}`, { studentId: r.student_id, centerId: r.center_id });
  for (const { studentId, centerId } of charged.values()) {
    await applyCredit(ex, centerId, studentId);
  }
  return { created: created.length };
}

/**
 * The daily job: the current Cairo month's fees for every active branch not being deleted, one
 * transaction per branch, so one branch's failure doesn't undo another's. Missed days heal
 * themselves (the next run creates what is missing); earlier months are never created.
 * A failing branch doesn't stop the others; the first failure is rethrown at the end.
 */
export async function runMonthlyCharges(db: Db, now: Date = new Date()): Promise<{ created: number }> {
  const period = periodOf(cairoDate(now));
  const branches = await db
    .select({ id: centers.id })
    .from(centers)
    .where(and(isNull(centers.deletedAt), eq(centers.active, true)))
    .orderBy(asc(centers.id));
  let created = 0;
  let failure: unknown = null;
  for (const { id } of branches) {
    try {
      const r = await db.transaction((tx) => ensureMonthlyCharges(tx, { period, centerId: id }));
      created += r.created;
    } catch (err) {
      failure ??= err;
    }
  }
  if (failure !== null) throw failure;
  return { created };
}

/**
 * Forgives the fees of an enrolment that never ran (ended on its start date): every charge
 * of it not yet waived with nothing paid is waived by the actor with `NEVER_RAN_REASON`, and
 * each is logged as `charge.autoWaive` on the student. Money already paid stays: such a
 * charge is left alone. The caller holds the student's lock. Returns how many were waived.
 */
export async function forgiveNeverRan(
  ex: Executor,
  centerId: string,
  enrollmentId: string,
  actorUserId: string,
): Promise<number> {
  const waived = await ex
    .update(charges)
    .set({ waivedAt: sql`now()`, waivedBy: actorUserId, waiveReason: NEVER_RAN_REASON })
    .where(
      and(
        eq(charges.enrollmentId, enrollmentId),
        eq(charges.centerId, centerId),
        isNull(charges.waivedAt),
        sql`${paidOf("charges")} = 0`,
      ),
    )
    .returning({ id: charges.id, studentId: charges.studentId, period: charges.period, amount: charges.amount });
  if (waived.length === 0) return 0;

  const [e] = await ex
    .select({ groupId: enrollments.groupId, code: students.code })
    .from(enrollments)
    .innerJoin(students, and(eq(students.id, enrollments.studentId), eq(students.centerId, enrollments.centerId)))
    .where(and(eq(enrollments.id, enrollmentId), eq(enrollments.centerId, centerId)));
  for (const c of waived) {
    await recordActivity(ex, {
      actor: { userId: actorUserId },
      centerId,
      action: "charge.autoWaive",
      entity: "student",
      entityId: c.studentId,
      details: {
        code: e?.code ?? null,
        chargeId: c.id,
        groupId: e?.groupId ?? null,
        period: c.period,
        amount: c.amount,
        reason: NEVER_RAN_REASON,
      },
    });
  }
  return waived.length;
}
