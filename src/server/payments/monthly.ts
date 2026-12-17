import { and, asc, eq, inArray, isNull, sql, type SQL } from "drizzle-orm";
import { centers, charges, enrollments, paymentAllocations, payments, students } from "@/db/schema";
import type { Db, Executor } from "@/db/types";
import ar from "@/i18n/dictionaries/ar.json";
import { cairoDate } from "@/lib/cairo-today";
import { periodBounds, periodOf } from "@/lib/payments/period";
import { recordActivity } from "../activity";
import { applyCredit, holdBranch, studentsWithCredit } from "./ledger";

// Monthly fees (spec 2026-12-14-payments-design §5.4). A charge is created per eligible
// enrolment and month, idempotently (unique enrolment + period), and the student's credit
// pays it at once. The amount is a snapshot: later changes to fees, pauses or states never
// edit an existing charge. Automatic creation is not logged (the rules reproduce it).

/**
 * The reasons written on a fee forgiven by itself: its enrolment never ran, it ended before the
 * fee's month began, or the student changed group and the first one covers the month. Stored
 * as data, like a typed reason, in Arabic (the centre's language), from the Arabic dictionary.
 */
export const NEVER_RAN_REASON: string = ar.payments.neverRanReason;
export const LEFT_BEFORE_REASON: string = ar.payments.leftBeforeReason;
export const CHANGED_GROUP_REASON: string = ar.payments.changedGroupReason;
const REASONS = { neverRan: NEVER_RAN_REASON, leftBefore: LEFT_BEFORE_REASON, changedGroup: CHANGED_GROUP_REASON };

type Narrow = { centerId?: string; studentId?: string; studentIds?: string[] };

const uuids = (ids: string[]) => sql`${`{${ids.join(",")}}`}::uuid[]`;

/**
 * Whether the enrolment wasn't over before the month whose 1st is `first` began, nor empty: it has
 * no end, or ends after that 1st (the end date is exclusive) and after its start date (one ended
 * on its start date never ran). Once an enrolment fails this, its fee for the month is a mistake:
 * `forgiveEnded` forgives it, and a later enrolment is charged. While it passes, its fee is the
 * month's fee, even after staff forgave it.
 */
function reallyRan(enrolment: "e" | "a" | "e2", first: SQL): SQL {
  const end = sql.raw(`${enrolment}.end_date`);
  return sql`(${end} IS NULL OR (${end} > ${first} AND ${end} > ${sql.raw(`${enrolment}.start_date`)}))`;
}

/**
 * Whether enrolment `e` could be charged for the month, by its dates and its branch: it starts on
 * or before the month's last day, it really ran in the month (`reallyRan`), and the branch bills
 * the month (not before `centers.fees_from`, ruling 23).
 */
function inMonth(period: string, only: Narrow): SQL {
  const { first, last } = periodBounds(period);
  const parts: SQL[] = [
    sql`e.start_date <= ${last}::date
      AND ${reallyRan("e", sql`${first}::date`)}
      AND EXISTS (
        SELECT 1 FROM centers b
        WHERE b.id = e.center_id AND (b.fees_from IS NULL OR b.fees_from COLLATE "C" <= ${period}::text)
      )`,
  ];
  if (only.centerId !== undefined) parts.push(sql`e.center_id = ${only.centerId}::uuid`);
  if (only.studentId !== undefined) parts.push(sql`e.student_id = ${only.studentId}::uuid`);
  if (only.studentIds !== undefined) parts.push(sql`e.student_id = ANY(${uuids(only.studentIds)})`);
  return sql.join(parts, sql` AND `);
}

/**
 * Whether the student changed group in the month and an earlier group covers it, so enrolment `e`
 * (of group `g`) owes nothing for it (ruling 29): `e` started within the month, and an enrolment
 * `a` of the same subject that started before it
 * - ended by the month's last day (one ended on the next month's 1st ran all of it), and
 * - has a fee for the month that stands, even if `a` never really ran: the family pays that one,
 *   not both. Or one that was forgiven, if `a` really ran in the month (`reallyRan`): else the
 *   night after staff forgave the first group's fee the new group would be charged. A mistaken
 *   `a` whose fee was forgiven covers nothing.
 * `a` is another group's, or the same group's when the student was in another one in between (they
 * went back). The same group with nothing in between is no change: `toCharge` deals with it.
 * `ended` narrows `a` to those enrolments.
 */
function changedGroup(period: SQL, ended?: string[]): SQL {
  const first = sql`(${period} || '-01')::date`;
  const next = sql`(${first} + interval '1 month')`;
  return sql`(e.start_date >= ${first} AND e.start_date < ${next} AND EXISTS (
    SELECT 1 FROM ${enrollments} a
    JOIN groups ag ON ag.id = a.group_id AND ag.center_id = a.center_id
    JOIN ${charges} ac ON ac.enrollment_id = a.id AND ac.center_id = a.center_id AND ac.period = ${period}
    WHERE a.student_id = e.student_id AND a.center_id = e.center_id AND ag.subject_id = g.subject_id
      AND (a.start_date, a.created_at) < (e.start_date, e.created_at)
      AND a.end_date < ${next} AND (ac.waived_at IS NULL OR ${reallyRan("a", first)})
      ${ended === undefined ? sql`` : sql`AND a.id = ANY(${uuids(ended)})`}
      AND (a.group_id <> e.group_id OR EXISTS (
        SELECT 1 FROM ${enrollments} m
        JOIN groups mg ON mg.id = m.group_id AND mg.center_id = m.center_id
        WHERE m.student_id = e.student_id AND m.center_id = e.center_id
          AND mg.subject_id = g.subject_id AND m.group_id <> e.group_id
          AND (m.end_date IS NULL OR m.end_date > m.start_date)
          AND (m.start_date, m.created_at) > (a.start_date, a.created_at)
          AND (m.start_date, m.created_at) < (e.start_date, e.created_at)
      ))
  ))`;
}

/**
 * The other way round: whether the group the student changed to already pays the month, so the
 * group they left (`e`, in `g`) isn't charged late. `e` ended by the month's last day, and an
 * enrolment of the same subject started after it, within the month, and has a fee for the month
 * that wasn't forgiven. So it was charged while `e` couldn't be (no price, a pause, a group
 * switched off).
 */
function nextGroupPays(period: string): SQL {
  const { first, last } = periodBounds(period);
  return sql`EXISTS (
    SELECT 1 FROM ${enrollments} n
    JOIN groups ng ON ng.id = n.group_id AND ng.center_id = n.center_id
    JOIN ${charges} nc ON nc.enrollment_id = n.id AND nc.center_id = n.center_id
      AND nc.period = ${period}::text AND nc.waived_at IS NULL
    WHERE n.student_id = e.student_id AND n.center_id = e.center_id AND ng.subject_id = g.subject_id
      AND e.end_date <= ${last}::date AND n.start_date >= ${first}::date
      AND (n.start_date, n.created_at) > (e.start_date, e.created_at)
  )`;
}

/**
 * The enrolments (`e`, with their group `g`) to charge for the month, as `FROM … WHERE …`. All hold:
 * - `inMonth`;
 * - its fee (the override, else the group's) is above 0;
 * - the student is active, not deleted and not hidden by a clean-up;
 * - the group is active and not paused for the month;
 * - it has no fee for the month yet, and neither has another enrolment of the student in the same
 *   group, unless that one was forgiven and never really ran in the month (rulings 24 and 30): a
 *   fee staff forgave for a month the student was there is still the group's fee for it;
 * - no earlier group the student left this month covers it (`changedGroup`);
 * - it isn't the group left for one that already pays the month (`nextGroupPays`).
 */
function toCharge(period: string, only: Narrow): SQL {
  return sql`FROM ${enrollments} e
    JOIN groups g ON g.id = e.group_id AND g.center_id = e.center_id
    JOIN ${students} s ON s.id = e.student_id AND s.center_id = e.center_id
    WHERE ${inMonth(period, only)}
      AND COALESCE(e.monthly_fee_override, g.monthly_fee) > 0
      AND s.status = 'active' AND s.deleted_at IS NULL AND s.cleanup_id IS NULL
      AND g.active
      AND NOT EXISTS (
        SELECT 1 FROM group_pauses gp
        WHERE gp.group_id = g.id AND gp.center_id = g.center_id
          AND ${period}::text BETWEEN gp.from_month AND gp.to_month
      )
      AND NOT EXISTS (
        SELECT 1 FROM ${enrollments} e2
        JOIN ${charges} c2 ON c2.enrollment_id = e2.id AND c2.center_id = e2.center_id
        WHERE e2.student_id = e.student_id AND e2.group_id = e.group_id AND e2.center_id = e.center_id
          AND c2.period = ${period}::text
          AND (e2.id = e.id OR c2.waived_at IS NULL OR ${reallyRan("e2", sql`${periodBounds(period).first}::date`)})
      )
      AND NOT ${changedGroup(sql`${period}::text`)}
      AND NOT ${nextGroupPays(period)}`;
}

/**
 * Creates `period`'s fee for every eligible enrolment (`toCharge`, narrowed to a branch or
 * students when given) and pays it from the student's credit. Run it in a transaction:
 * 1. Locks, `FOR UPDATE` in id order, every student with an enrolment that could qualify
 *    (`inMonth`), so every money write below is under the student's lock, as everywhere else. A
 *    caller already holding the lock keeps it.
 * 2. One `INSERT … SELECT … ON CONFLICT DO NOTHING` for the locked students only. It is a new
 *    statement, so (READ COMMITTED) it sees what desks committed while it waited for locks.
 *    Enrolments that get their fee together follow the same rules: of two in one group only the
 *    one that started first is charged, and none that an earlier group left this month covers.
 *    That is why a join runs this for all the student's enrolments, not only the new one.
 * 3. Applies credit for the students charged who have any.
 * The caller holds the branch's row first (`holdBranch`, or the stronger `holdRequirements`).
 */
export async function ensureMonthlyCharges(
  ex: Executor,
  { period, ...only }: { period: string } & Narrow,
): Promise<{ created: number }> {
  // A monthly fee is due on the 1st.
  const { first, last } = periodBounds(period);
  // Both drivers (Neon, PGlite) answer a raw statement with `{ rows }`.
  const locked = (
    (await ex.execute(sql`
      SELECT s.id FROM ${students} s
      WHERE EXISTS (
        SELECT 1 FROM ${enrollments} e
        WHERE e.student_id = s.id AND e.center_id = s.center_id AND ${inMonth(period, only)}
      )
      ORDER BY s.id
      FOR UPDATE
    `)) as unknown as { rows: { id: string }[] }
  ).rows.map((r) => r.id);
  if (locked.length === 0) return { created: 0 };

  const created = (
    (await ex.execute(sql`
      WITH owed AS (
        SELECT e.id, e.center_id, e.student_id, e.group_id, g.subject_id, e.start_date, e.end_date, e.created_at,
          COALESCE(e.monthly_fee_override, g.monthly_fee) AS fee
        ${toCharge(period, only)} AND e.student_id = ANY(${uuids(locked)})
      )
      INSERT INTO ${charges} (center_id, student_id, kind, enrollment_id, period, amount, due_date)
      SELECT e.center_id, e.student_id, 'monthly', e.id, ${period}::text, e.fee, ${first}::date
      FROM owed e
      WHERE NOT EXISTS (
        SELECT 1 FROM owed a
        WHERE a.student_id = e.student_id AND a.center_id = e.center_id AND (
          (a.group_id = e.group_id AND (a.start_date, a.created_at, a.id) < (e.start_date, e.created_at, e.id))
          OR (a.subject_id = e.subject_id AND (a.start_date, a.created_at) < (e.start_date, e.created_at)
            AND a.end_date <= ${last}::date AND e.start_date >= ${first}::date)
        )
      )
      ON CONFLICT (enrollment_id, period) DO NOTHING
      RETURNING student_id, center_id
    `)) as unknown as { rows: { student_id: string; center_id: string }[] }
  ).rows;

  // Every student charged is already locked (step 1): apply their credit.
  const charged = new Map<string, Set<string>>();
  for (const r of created) charged.set(r.center_id, (charged.get(r.center_id) ?? new Set()).add(r.student_id));
  for (const [centerId, ids] of charged) {
    for (const id of await studentsWithCredit(ex, centerId, [...ids])) await applyCredit(ex, centerId, id);
  }
  return { created: created.length };
}

/** How many students one transaction of the daily job charges. */
const BATCH = 100;

/**
 * The daily job: the current Cairo month's fees for every active branch not being deleted. A
 * branch's students still to charge are taken in id order, `batch` at a time, each batch in its
 * own transaction: it holds the branch's row, then locks its students, then decides again who is
 * charged. A job that is stopped keeps the batches done, and the next run creates only what is
 * missing; earlier months are never created. A failing batch or branch doesn't stop the others;
 * the first failure is rethrown at the end.
 */
export async function runMonthlyCharges(
  db: Db,
  now: Date = new Date(),
  batch: number = BATCH,
): Promise<{ created: number }> {
  const period = periodOf(cairoDate(now));
  const branches = await db
    .select({ id: centers.id })
    .from(centers)
    .where(and(isNull(centers.deletedAt), eq(centers.active, true)))
    .orderBy(asc(centers.id));
  let created = 0;
  let failure: unknown = null;
  const attempt = async (work: () => Promise<void>) => {
    try {
      await work();
    } catch (err) {
      failure ??= err;
    }
  };
  for (const { id: centerId } of branches) {
    await attempt(async () => {
      const { rows } = (await db.execute(
        sql`SELECT DISTINCT e.student_id AS id ${toCharge(period, { centerId })} ORDER BY 1`,
      )) as unknown as { rows: { id: string }[] };
      for (let i = 0; i < rows.length; i += batch) {
        const studentIds = rows.slice(i, i + batch).map((r) => r.id);
        await attempt(async () => {
          const r = await db.transaction(async (tx) => {
            await holdBranch(tx, centerId);
            return ensureMonthlyCharges(tx, { period, centerId, studentIds });
          });
          created += r.created;
        });
      }
    });
  }
  if (failure !== null) throw failure;
  return { created };
}

/**
 * Forgives the monthly fees a student turns out not to owe now that `enrollmentIds` have ended:
 * - every fee of one that never ran (ended on its start date);
 * - of any other, the fees of months whose 1st is on or after its end date (ruling 26);
 * - the fee of a group of the same subject joined earlier in the month one of them was left: the
 *   student changed group, and the first one covers the month (`changedGroup`, ruling 29).
 * Credit that paid such a fee goes back to the student (ruling 25): its allocations, which no
 * receipt prints, are deleted, the one exception to "never deleted", and the credit is applied
 * again to their other open fees. A fee with money on it from a receipt not cancelled is left
 * exactly as it is, for a person to decide.
 *
 * Each is waived by the actor with its reason and logged as `charge.autoWaive` on the student,
 * with the credit returned. The caller has written the end dates and holds the student's lock.
 * Returns how many were waived.
 */
export async function forgiveEnded(
  ex: Executor,
  centerId: string,
  studentId: string,
  enrollmentIds: string[],
  actorUserId: string,
): Promise<number> {
  if (enrollmentIds.length === 0) return 0;
  const neverRan = sql`(e.id = ANY(${uuids(enrollmentIds)}) AND e.end_date = e.start_date)`;
  const leftBefore = sql`(e.id = ANY(${uuids(enrollmentIds)}) AND c.due_date >= e.end_date)`;
  const own = await forgiveWhere(
    ex,
    centerId,
    studentId,
    sql`(${neverRan} OR ${leftBefore})`,
    sql`CASE WHEN ${neverRan} THEN 'neverRan' ELSE 'leftBefore' END`,
    actorUserId,
  );
  // After those: a first group whose own fee was just forgiven covers nothing.
  const next = await forgiveWhere(
    ex,
    centerId,
    studentId,
    changedGroup(sql`c.period`, enrollmentIds),
    sql`'changedGroup'`,
    actorUserId,
  );
  // All of them are forgiven by now, so the credit can't land on one of them again.
  if (own.released || next.released) await applyCredit(ex, centerId, studentId);
  return own.waived + next.waived;
}

/**
 * One round of `forgiveEnded`: forgives the student's monthly fees (`c`, of enrolment `e` in group
 * `g`) that meet `which` and have no money from a receipt not cancelled; `why` is the SQL of the
 * reason's key in `REASONS`. Says how many, and whether credit was released (not applied again here).
 */
async function forgiveWhere(
  ex: Executor,
  centerId: string,
  studentId: string,
  which: SQL,
  why: SQL,
  actorUserId: string,
): Promise<{ waived: number; released: boolean }> {
  const { rows: unowed } = (await ex.execute(sql`
    SELECT c.id, c.period, c.amount, e.group_id, s.code,
      ${why} AS why
    FROM ${charges} c
    JOIN ${enrollments} e ON e.id = c.enrollment_id AND e.center_id = c.center_id
    JOIN groups g ON g.id = e.group_id AND g.center_id = e.center_id
    JOIN ${students} s ON s.id = c.student_id AND s.center_id = c.center_id
    WHERE c.student_id = ${studentId}::uuid AND c.center_id = ${centerId}::uuid AND c.waived_at IS NULL
      AND ${which}
      AND NOT EXISTS (
        SELECT 1 FROM payment_allocations pa
        JOIN payments p ON p.id = pa.payment_id AND p.center_id = pa.center_id AND p.voided_at IS NULL
        WHERE pa.charge_id = c.id AND pa.center_id = c.center_id AND pa.on_receipt
      )
    ORDER BY c.due_date, c.created_at, c.id
  `)) as unknown as {
    rows: { id: string; period: string; amount: number; group_id: string; code: string; why: keyof typeof REASONS }[];
  };
  if (unowed.length === 0) return { waived: 0, released: false };
  const ids = unowed.map((c) => c.id);

  // What is left on them is credit applied later: give it back. A cancelled receipt's rows stay.
  const live = ex
    .select({ id: payments.id })
    .from(payments)
    .where(and(eq(payments.studentId, studentId), eq(payments.centerId, centerId), isNull(payments.voidedAt)));
  const freed = await ex
    .delete(paymentAllocations)
    .where(
      and(
        inArray(paymentAllocations.chargeId, ids),
        eq(paymentAllocations.centerId, centerId),
        eq(paymentAllocations.onReceipt, false),
        inArray(paymentAllocations.paymentId, live),
      ),
    )
    .returning({ chargeId: paymentAllocations.chargeId, amount: paymentAllocations.amount });
  const returned = new Map<string, number>();
  for (const f of freed) returned.set(f.chargeId, (returned.get(f.chargeId) ?? 0) + f.amount);

  for (const c of unowed) {
    const reason = REASONS[c.why];
    await ex
      .update(charges)
      .set({ waivedAt: sql`now()`, waivedBy: actorUserId, waiveReason: reason })
      .where(and(eq(charges.id, c.id), eq(charges.centerId, centerId)));
    await recordActivity(ex, {
      actor: { userId: actorUserId },
      centerId,
      action: "charge.autoWaive",
      entity: "student",
      entityId: studentId,
      details: {
        code: c.code,
        chargeId: c.id,
        groupId: c.group_id,
        period: c.period,
        amount: c.amount,
        creditReturned: returned.get(c.id) ?? 0,
        reason,
      },
    });
  }
  return { waived: unowed.length, released: freed.length > 0 };
}
