import Link from "next/link";
import { cairoDateTime } from "@/components/payments/labels";
import { NamedIcon } from "@/components/shell/icons";
import { localizePath } from "@/i18n/config";
import type { Dictionary } from "@/i18n/get-dictionary";
import type { Locale } from "@/i18n/config";
import { formatNumber, formatTime } from "@/i18n/format";
import { interpolate } from "@/i18n/interpolate";
import { localName } from "@/i18n/local-name";
import { formatMoneyPiasters } from "@/lib/money";
import type { DashboardFigures } from "@/server/dashboard";
import type { TodaySession } from "@/server/setup/today";
import { EmptyArea } from "./EmptyArea";

const ICON = "size-5";

/** The admin home: a greeting, the branch being viewed, today's numbers and lists. */
export function DashboardHome({
  name,
  scopeName,
  dict,
  locale,
  sessions,
  hasRooms,
  showRooms,
  showSessions,
  showPayments,
  showBranch,
  studentCount,
  figures,
}: {
  name: string;
  scopeName: string;
  dict: Dictionary;
  locale: Locale;
  sessions: TodaySession[];
  hasRooms: boolean;
  /** The actor may see rooms (`groups.view` or `rooms.view`); the rooms card is hidden otherwise. */
  showRooms: boolean;
  /** The actor holds `groups.view`: the sessions card names groups, subjects and teachers. */
  showSessions: boolean;
  /** The actor holds `payments.view`: the latest receipts show. */
  showPayments: boolean;
  /** "All branches": each receipt names its branch. */
  showBranch: boolean;
  /** Visible, active students; null when the actor lacks `students.view`. */
  studentCount: number | null;
  figures: DashboardFigures;
}) {
  const d = dict.dashboard;
  // Nothing to count before the first student; a number the actor may not see is left out.
  const numbers =
    studentCount === 0
      ? []
      : [
          { label: d.numbers.students, value: studentCount === null ? null : formatNumber(studentCount, locale) },
          {
            label: d.numbers.attended,
            value: figures.attendedToday === null ? null : formatNumber(figures.attendedToday, locale),
          },
          {
            label: d.numbers.collected,
            value: figures.collectedToday === null ? null : formatMoneyPiasters(figures.collectedToday, locale),
          },
          { label: d.numbers.owed, value: figures.owed === null ? null : formatMoneyPiasters(figures.owed, locale) },
        ].filter((n) => n.value !== null);
  const recent = figures.recent ?? [];
  return (
    <>
      <header className="flex flex-col gap-1">
        <h1 className="text-2xl font-black text-espresso md:text-3xl dark:text-foreground">
          {interpolate(d.greeting, { name })}
        </h1>
        <p className="text-base text-brown-800 dark:text-muted-foreground">
          {interpolate(d.viewing, { branch: scopeName })}
        </p>
      </header>
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <EmptyArea
          id="numbers"
          title={d.numbers.title}
          body={numbers.length > 0 ? undefined : d.numbers.empty}
          icon={<NamedIcon name="ChartColumn" className={ICON} />}
        >
          {numbers.length > 0 ? (
            <dl className="grid grid-cols-2 gap-x-4 gap-y-5">
              {numbers.map((n) => (
                <div key={n.label} className="flex min-w-0 flex-col gap-0.5">
                  <dt className="text-sm text-brown-800 dark:text-muted-foreground">{n.label}</dt>
                  <dd className="text-2xl font-black break-words text-espresso tabular-nums sm:text-3xl dark:text-foreground">
                    <bdi>{n.value}</bdi>
                  </dd>
                </div>
              ))}
            </dl>
          ) : null}
        </EmptyArea>
        {showSessions ? (
        <EmptyArea
          id="sessions"
          title={d.sessions.title}
          body={sessions.length === 0 ? d.sessions.empty : undefined}
          icon={<NamedIcon name="CalendarClock" className={ICON} />}
        >
          {sessions.length > 0 ? (
            <ul className="flex flex-col divide-y divide-brown-800/10 dark:divide-white/10">
              {sessions.map((s) => (
                <li key={s.groupId} className="flex flex-col gap-0.5 py-2.5 first:pt-0 last:pb-0">
                  <span className="font-bold text-espresso dark:text-foreground">
                    {s.subject && s.level ? (
                      <>
                        <bdi>{localName(s.subject, locale)}</bdi>
                        {" – "}
                        <bdi>{localName(s.level, locale)}</bdi>
                      </>
                    ) : null}
                  </span>
                  <span className="text-sm text-brown-800 dark:text-muted-foreground">
                    <bdi dir="ltr">
                      {formatTime(s.startTime, locale)} – {formatTime(s.endTime, locale)}
                    </bdi>
                    {" · "}
                    {d.sessions.room} <bdi>{s.room.name}</bdi>
                  </span>
                </li>
              ))}
            </ul>
          ) : null}
        </EmptyArea>
        ) : null}
        {showRooms ? (
          <EmptyArea
            id="rooms"
            title={d.rooms.title}
            body={sessions.length > 0 ? undefined : hasRooms ? d.rooms.waiting : d.rooms.empty}
            icon={<NamedIcon name="DoorOpen" className={ICON} />}
          >
            {sessions.length > 0 ? (
              <ul className="flex flex-col divide-y divide-brown-800/10 dark:divide-white/10">
                {sessions.map((s) => {
                  const over = s.enrolled > s.room.capacity;
                  return (
                    <li key={s.groupId} className="flex items-center justify-between gap-3 py-2.5 first:pt-0 last:pb-0">
                      <span className="min-w-0 text-sm text-brown-800 dark:text-muted-foreground">
                        <bdi>{s.room.name}</bdi>
                        {" · "}
                        <bdi dir="ltr">{formatTime(s.startTime, locale)}</bdi>
                        {s.subject ? (
                          <>
                            {" · "}
                            <bdi>{localName(s.subject, locale)}</bdi>
                          </>
                        ) : null}
                      </span>
                      <span
                        className={
                          over
                            ? "shrink-0 font-bold text-destructive"
                            : "shrink-0 font-bold text-espresso dark:text-foreground"
                        }
                      >
                        <bdi dir="ltr">
                          {interpolate(d.rooms.occupancy, {
                            enrolled: formatNumber(s.enrolled, locale),
                            capacity: formatNumber(s.room.capacity, locale),
                          })}
                        </bdi>
                        {over ? <span className="ms-2 text-xs font-semibold">{d.rooms.over}</span> : null}
                      </span>
                    </li>
                  );
                })}
              </ul>
            ) : null}
          </EmptyArea>
        ) : null}
        {showPayments ? (
          <EmptyArea
            id="payments"
            title={d.payments.title}
            body={recent.length === 0 ? d.payments.empty : undefined}
            icon={<NamedIcon name="Receipt" className={ICON} />}
          >
            {recent.length > 0 ? (
              <>
                <ul className="flex flex-col divide-y divide-brown-800/10 dark:divide-white/10">
                  {recent.map((p) => {
                    const at = cairoDateTime(p.receivedAt, locale);
                    return (
                      <li key={p.paymentId} className="flex items-center justify-between gap-3 py-2.5 first:pt-0 last:pb-0">
                        <span className="flex min-w-0 flex-col gap-0.5">
                          <bdi className="truncate font-bold text-espresso dark:text-foreground">{p.studentName}</bdi>
                          <span className="text-sm text-brown-800 dark:text-muted-foreground">
                            {at.date} · <bdi>{at.time}</bdi>
                            {showBranch ? (
                              <>
                                {" · "}
                                <bdi>{localName({ name: p.branchName, nameEn: p.branchNameEn }, locale)}</bdi>
                              </>
                            ) : null}
                          </span>
                        </span>
                        <bdi className="shrink-0 font-bold text-espresso tabular-nums dark:text-foreground">
                          {formatMoneyPiasters(p.amount, locale)}
                        </bdi>
                      </li>
                    );
                  })}
                </ul>
                <Link
                  href={localizePath(locale, "/admin/payments")}
                  className="w-fit text-sm font-bold text-brand-800 underline underline-offset-4 dark:text-brand-300"
                >
                  {d.payments.all}
                </Link>
              </>
            ) : null}
          </EmptyArea>
        ) : null}
      </div>
    </>
  );
}
