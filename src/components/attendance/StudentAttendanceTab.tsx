"use client";

import Link from "next/link";
import { Badge } from "@/components/ui/badge";
import type { AttendanceStatus } from "@/db/schema";
import { localizePath } from "@/i18n/config";
import { formatDate, formatNumber } from "@/i18n/format";
import { useI18n } from "@/i18n/I18nProvider";
import { interpolate } from "@/i18n/interpolate";
import { groupDisplayName } from "@/lib/group-name";
import type { StudentAttendance } from "@/server/attendance/history";

// The student profile's «الحضور» tab (spec 2026-12-14-attendance-design §5.3): the totals by
// status, then the student's rows newest first: day, group, status and a guest badge. Each day
// opens that session's register. No time is shown: a change after close rewrites it (§5.7).

const STATUSES: readonly AttendanceStatus[] = ["present", "late", "absent", "excused"];

export const STATUS_CLASS: Record<AttendanceStatus, string> = {
  present: "bg-emerald-500/15 text-emerald-900 dark:text-emerald-100",
  late: "bg-amber-400/20 text-amber-950 dark:text-amber-100",
  absent: "bg-destructive/10 text-destructive",
  excused: "bg-sky-500/15 text-sky-950 dark:text-sky-100",
};

/** A session's Cairo date (`YYYY-MM-DD`) as a Date that is that day in Cairo. */
export const dayOf = (date: string) => new Date(`${date}T12:00:00Z`);

export const sessionPath = (sessionId: string) => `/admin/attendance/${sessionId}`;

export function StudentAttendanceTab({ history }: { history: StudentAttendance }) {
  const { t, locale } = useI18n();
  const a = t.attendance;
  const h = a.history;
  return (
    <section
      aria-labelledby="student-attendance"
      className="flex flex-col gap-4 rounded-xl bg-card p-4 ring-1 ring-foreground/10"
    >
      <h2 id="student-attendance" className="text-lg font-bold">
        {h.title}
      </h2>

      <dl data-counts="" aria-label={h.countsLabel} className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        {STATUSES.map((s) => (
          <div key={s} className={`flex flex-col rounded-lg px-3 py-2 ${STATUS_CLASS[s]}`}>
            <dt className="text-xs">{a.status[s]}</dt>
            <dd className="text-xl font-black tabular-nums">{formatNumber(history.counts[s], locale)}</dd>
          </div>
        ))}
      </dl>

      {history.rows.length === 0 ? (
        <p className="text-sm text-muted-foreground">{h.empty}</p>
      ) : (
        <ol className="flex flex-col gap-2">
          {history.rows.map((r) => {
            const day = formatDate(dayOf(r.date), locale);
            return (
              <li
                key={r.sessionId}
                className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg bg-muted/50 px-3 py-2 text-sm"
              >
                <Link
                  href={localizePath(locale, sessionPath(r.sessionId))}
                  aria-label={interpolate(h.openRegister, { date: day })}
                  className="font-medium underline-offset-4 hover:underline"
                >
                  {day}
                </Link>
                <span className="me-auto min-w-0 text-muted-foreground">
                  <bdi>{groupDisplayName(r.group, locale)}</bdi>
                </span>
                {r.guest && <Badge variant="outline">{h.guest}</Badge>}
                <span className={`rounded-md px-2 py-0.5 text-xs font-medium ${STATUS_CLASS[r.status]}`}>
                  {a.status[r.status]}
                </span>
              </li>
            );
          })}
        </ol>
      )}
    </section>
  );
}
