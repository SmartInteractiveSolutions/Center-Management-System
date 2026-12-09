import Link from "next/link";
import type { Locale } from "@/i18n/config";
import { formatTime, formatWeekdays } from "@/i18n/format";
import type { Dictionary } from "@/i18n/get-dictionary";
import { interpolate } from "@/i18n/interpolate";
import { localName } from "@/i18n/local-name";
import { cn } from "@/lib/utils";

type Named = { name: string; nameEn: string | null };
type T = Dictionary["site"]["timetable"];

/**
 * The fields of a group this timetable reads. `SiteGroup` (from `@/server/site/types`) fits
 * it; it is spelled out here because components under `site/` import nothing from
 * `@/server`, and so that nothing else on a row (a fee or a room, say) can ever reach the page.
 */
export type TimetableGroup = {
  id: string;
  level: Named & { id: string };
  subject: Named & { id: string };
  /** Null when the teacher is hidden or inactive: the cell stays empty. */
  teacher: Named | null;
  weekdays: number[];
  /** `HH:MM` */
  startTime: string;
  endTime: string;
};

/** The chosen level and subject; `SiteFilters` fits it. */
export type TimetableFilters = { levelId: string | null; subjectId: string | null };

export type TimetableBranch = Named & { code: string };

/** The distinct levels of the groups, in the order they come in (already by level). */
export function timetableLevels(groups: TimetableGroup[]): (Named & { id: string })[] {
  const byId = new Map<string, Named & { id: string }>();
  for (const g of groups) if (!byId.has(g.level.id)) byId.set(g.level.id, g.level);
  return [...byId.values()];
}

/** The distinct subjects of the groups, sorted by the name shown in `locale`. */
export function timetableSubjects(groups: TimetableGroup[], locale: Locale): (Named & { id: string })[] {
  const byId = new Map<string, Named & { id: string }>();
  for (const g of groups) if (!byId.has(g.subject.id)) byId.set(g.subject.id, g.subject);
  return [...byId.values()].sort((a, b) =>
    localName(a, locale).localeCompare(localName(b, locale), locale),
  );
}

const PILL =
  "inline-flex h-10 items-center rounded-full border px-5 text-base font-bold transition-colors outline-none focus-visible:ring-3 focus-visible:ring-ring/60";

/**
 * The branch picker: every branch as a link to `?branch=<code>` (no JavaScript needed),
 * with the chosen one marked. Until one is chosen it asks the visitor to pick.
 */
export function TimetableBranches({
  branches,
  current,
  action,
  locale,
  t,
}: {
  branches: TimetableBranch[];
  /** The chosen branch's code, or null. */
  current: string | null;
  /** The page path, e.g. `/en/timetable`. */
  action: string;
  locale: Locale;
  t: T;
}) {
  if (branches.length === 0) return <Empty>{t.empty}</Empty>;

  return (
    <div className="flex flex-col gap-4">
      {current === null ? (
        <p className="text-lg leading-8 font-bold text-brown-800 dark:text-cream/85">{t.pickBranch}</p>
      ) : null}
      <nav aria-label={t.branches}>
        <ul className="flex flex-wrap gap-3">
          {branches.map((b) => {
            const chosen = b.code === current;
            return (
              <li key={b.code}>
                <Link
                  href={`${action}?branch=${encodeURIComponent(b.code)}`}
                  aria-current={chosen ? "page" : undefined}
                  scroll={false}
                  className={cn(
                    PILL,
                    chosen
                      ? "border-brown-500 bg-brown-500 text-cream dark:border-brand-500 dark:bg-brand-500 dark:text-espresso"
                      : "border-brown-500/35 text-brown-800 hover:border-brown-500 hover:bg-brown-500/[.06] dark:border-cream/25 dark:text-cream dark:hover:border-cream/60 dark:hover:bg-cream/[.06]",
                  )}
                >
                  <span dir="auto">{localName(b, locale)}</span>
                </Link>
              </li>
            );
          })}
        </ul>
      </nav>
    </div>
  );
}

function Empty({ children }: { children: string }) {
  return (
    <p className="rounded-2xl border border-dashed border-brown-500/30 px-6 py-10 text-center text-base leading-8 text-[#6B4A33] dark:border-cream/20 dark:text-cream/70">
      {children}
    </p>
  );
}

/** The five fields of a group, as shown in both the table and the phone cards. */
function cells(g: TimetableGroup, locale: Locale, t: T) {
  return [
    { label: t.subject, value: <span dir="auto">{localName(g.subject, locale)}</span> },
    { label: t.level, value: <span dir="auto">{localName(g.level, locale)}</span> },
    {
      label: t.teacher,
      value: g.teacher ? <span dir="auto">{localName(g.teacher, locale)}</span> : null,
    },
    { label: t.days, value: formatWeekdays(g.weekdays, locale) },
    {
      label: t.time,
      value: interpolate(t.timeRange, {
        start: formatTime(g.startTime, locale),
        end: formatTime(g.endTime, locale),
      }),
    },
  ];
}

/**
 * A branch's public timetable, narrowed to the chosen level and subject, grouped under
 * each level's name in the order given. Each group shows exactly its subject, level,
 * teacher, days and time: a table from tablets up, a stacked card on phones.
 * Presentation only: only the fields named above are ever read.
 */
export function Timetable({
  groups,
  filters,
  locale,
  t,
}: {
  groups: TimetableGroup[];
  filters: TimetableFilters;
  locale: Locale;
  t: T;
}) {
  const shown = groups.filter(
    (g) =>
      (!filters.levelId || g.level.id === filters.levelId) &&
      (!filters.subjectId || g.subject.id === filters.subjectId),
  );
  if (groups.length === 0) return <Empty>{t.empty}</Empty>;
  // The branch has groups, just none for the chosen level and subject together.
  if (shown.length === 0) return <Empty>{t.noMatches}</Empty>;

  const levels = timetableLevels(shown).map((level) => ({
    level,
    rows: shown.filter((g) => g.level.id === level.id),
  }));
  const headers = [t.subject, t.level, t.teacher, t.days, t.time];

  return (
    <div className="flex flex-col gap-14">
      {levels.map(({ level, rows }) => {
        const headingId = `timetable-${level.id}`;
        return (
          <section key={level.id} aria-labelledby={headingId}>
            <h2
              id={headingId}
              className="mb-6 border-b border-brown-500/20 pb-3 font-(family-name:--font-aref-ruqaa) text-[clamp(30px,3.6vw,42px)] leading-tight font-bold dark:border-cream/15"
            >
              <span dir="auto">{localName(level, locale)}</span>
            </h2>

            <table
              aria-labelledby={headingId}
              className="hidden w-full border-collapse text-start md:table"
            >
              <thead>
                <tr className="border-b border-brown-500/25 dark:border-cream/20">
                  {headers.map((h) => (
                    <th
                      key={h}
                      scope="col"
                      className="px-4 pb-3 text-start text-sm font-bold text-brown-800 first:ps-0 dark:text-cream/80"
                    >
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {rows.map((g) => (
                  <tr
                    key={g.id}
                    className="border-b border-brown-500/12 last:border-b-0 dark:border-cream/10"
                  >
                    {cells(g, locale, t).map((c, i) => (
                      <td
                        key={c.label}
                        className={cn(
                          "px-4 py-4 align-top text-base leading-7 first:ps-0",
                          i === 0
                            ? "font-bold text-espresso dark:text-cream"
                            : "text-[#6B4A33] dark:text-cream/75",
                          i === 4 && "whitespace-nowrap tabular-nums",
                        )}
                      >
                        {c.value}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>

            <ul className="flex flex-col gap-4 md:hidden">
              {rows.map((g) => (
                <li
                  key={g.id}
                  className="rounded-2xl border border-brown-500/20 bg-brown-500/[.03] px-5 py-4 dark:border-cream/15 dark:bg-cream/[.03]"
                >
                  <dl className="grid grid-cols-[auto_1fr] gap-x-5 gap-y-2 text-base leading-7">
                    {cells(g, locale, t).map((c, i) => (
                      <div key={c.label} className="contents">
                        <dt className="text-sm leading-7 font-bold text-brown-800 dark:text-cream/70">
                          {c.label}
                        </dt>
                        <dd
                          className={cn(
                            i === 0
                              ? "font-bold text-espresso dark:text-cream"
                              : "text-[#6B4A33] dark:text-cream/80",
                            i === 4 && "tabular-nums",
                          )}
                        >
                          {c.value}
                        </dd>
                      </div>
                    ))}
                  </dl>
                </li>
              ))}
            </ul>
          </section>
        );
      })}
    </div>
  );
}
