import { NamedIcon } from "@/components/shell/icons";
import type { Dictionary } from "@/i18n/get-dictionary";
import type { Locale } from "@/i18n/config";
import { formatNumber, formatTime } from "@/i18n/format";
import { interpolate } from "@/i18n/interpolate";
import { localName } from "@/i18n/local-name";
import type { TodaySession } from "@/server/setup/today";
import { EmptyArea } from "./EmptyArea";

const ICON = "size-5";

/** The admin home: a greeting, the branch being viewed and four honest empty areas. */
export function DashboardHome({
  name,
  scopeName,
  dict,
  locale,
  sessions,
  hasRooms,
  showRooms,
  showSessions,
  studentCount,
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
  /** Visible, active students; null when the actor lacks `students.view`. */
  studentCount: number | null;
}) {
  const d = dict.dashboard;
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
          body={studentCount ? undefined : d.numbers.empty}
          icon={<NamedIcon name="ChartColumn" className={ICON} />}
        >
          {studentCount ? (
            <dl className="flex flex-col gap-0.5">
              <dt className="text-sm text-brown-800 dark:text-muted-foreground">{d.numbers.students}</dt>
              <dd className="text-3xl font-black text-espresso dark:text-foreground">
                <bdi>{formatNumber(studentCount, locale)}</bdi>
              </dd>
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
        <EmptyArea
          id="payments"
          title={d.payments.title}
          body={d.payments.empty}
          icon={<NamedIcon name="Receipt" className={ICON} />}
        />
      </div>
    </>
  );
}
