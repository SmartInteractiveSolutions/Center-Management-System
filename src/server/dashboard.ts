import { and, desc, eq, gte, inArray, isNull, lt, sql } from "drizzle-orm";
import { attendance, centers, classSessions, payments, students } from "@/db/schema";
import type { Db } from "@/db/types";
import { cairoDate, cairoDayStart, nextDate } from "@/lib/cairo-today";
import { can } from "@/lib/permissions";
import type { Actor } from "./actor";
import { scopeOwes } from "./payments/ledger";
import { centerFilter, type CenterScope } from "./scope";
import { notHiddenStudent } from "./students/visible";

// The admin home's numbers (redesign spec §5.4). Each is null when the actor may not see it, so
// the screen never shows a zero that means "not allowed". "All branches" adds the branches up.

export type RecentPayment = {
  paymentId: string;
  receiptNo: number;
  studentName: string;
  /** Piasters. */
  amount: number;
  /** ISO timestamp. */
  receivedAt: string;
  branchName: string;
  branchNameEn: string | null;
};

export type DashboardFigures = {
  /** Students who came today, late ones and guests included; null without `attendance.view`. */
  attendedToday: number | null;
  /** Piasters taken today (Cairo) without cancelled receipts; null without `payments.view`. */
  collectedToday: number | null;
  /** Piasters every student owes now, together; null without `payments.view`. */
  owed: number | null;
  /** The latest receipts that aren't cancelled; null without `payments.view`. */
  recent: RecentPayment[] | null;
};

export const RECENT_PAYMENTS = 6;

export async function dashboardFigures(
  db: Db,
  actor: Actor,
  scope: CenterScope,
  now: Date = new Date(),
): Promise<DashboardFigures> {
  const today = cairoDate(now);
  const money = can(actor, "payments.view");
  const [attendedToday, collectedToday, owed, recent] = await Promise.all([
    can(actor, "attendance.view") ? attendedOn(db, scope, today) : null,
    money ? collectedOn(db, scope, today) : null,
    money ? scopeOwes(db, scope, today) : null,
    money ? recentPayments(db, scope) : null,
  ]);
  return { attendedToday, collectedToday, owed, recent };
}

async function attendedOn(db: Db, scope: CenterScope, date: string): Promise<number> {
  const [row] = await db
    .select({ n: sql<number>`COUNT(DISTINCT ${attendance.studentId})`.mapWith(Number) })
    .from(attendance)
    .innerJoin(
      classSessions,
      and(eq(classSessions.id, attendance.sessionId), eq(classSessions.centerId, attendance.centerId)),
    )
    .innerJoin(students, and(eq(students.id, attendance.studentId), eq(students.centerId, attendance.centerId)))
    .where(
      and(
        centerFilter(attendance.centerId, scope),
        eq(classSessions.date, date),
        inArray(attendance.status, ["present", "late"]),
        notHiddenStudent(),
      ),
    );
  return row?.n ?? 0;
}

async function collectedOn(db: Db, scope: CenterScope, date: string): Promise<number> {
  const [row] = await db
    .select({ total: sql<number>`COALESCE(SUM(${payments.amount}), 0)`.mapWith(Number) })
    .from(payments)
    .where(
      and(
        centerFilter(payments.centerId, scope),
        isNull(payments.voidedAt),
        gte(payments.receivedAt, cairoDayStart(date)),
        lt(payments.receivedAt, cairoDayStart(nextDate(date))),
      ),
    );
  return row?.total ?? 0;
}

async function recentPayments(db: Db, scope: CenterScope): Promise<RecentPayment[]> {
  const rows = await db
    .select({
      paymentId: payments.id,
      receiptNo: payments.receiptNo,
      studentName: students.fullName,
      amount: payments.amount,
      receivedAt: payments.receivedAt,
      branchName: centers.name,
      branchNameEn: centers.nameEn,
    })
    .from(payments)
    .innerJoin(students, and(eq(students.id, payments.studentId), eq(students.centerId, payments.centerId)))
    .innerJoin(centers, eq(centers.id, payments.centerId))
    .where(and(centerFilter(payments.centerId, scope), isNull(payments.voidedAt)))
    .orderBy(desc(payments.receivedAt), desc(payments.receiptNo))
    .limit(RECENT_PAYMENTS);
  return rows.map((r) => ({ ...r, receivedAt: r.receivedAt.toISOString() }));
}
