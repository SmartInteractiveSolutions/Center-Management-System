import type { Metadata } from "next";
import { Suspense } from "react";
import { FilterBar, type FilterField } from "@/components/site/FilterBar";
import {
  Timetable,
  TimetableBranches,
  timetableLevels,
  timetableSubjects,
} from "@/components/site/Timetable";
import { localizePath, type Locale } from "@/i18n/config";
import { currentLocale } from "@/i18n/current-locale";
import { getDictionary, type Dictionary } from "@/i18n/get-dictionary";
import { localName } from "@/i18n/local-name";
import { siteAlternates } from "@/lib/site-url";
import { getSiteBranches, getSiteTimetable } from "@/server/site/cached";
import { parseSiteFilters } from "@/server/site/filters";

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

export async function generateMetadata(): Promise<Metadata> {
  const lang = await currentLocale();
  const dict = await getDictionary(lang);
  return {
    title: dict.meta.titles.siteTimetable,
    description: dict.meta.descriptions.siteTimetable,
    // The filters never change the canonical page.
    alternates: siteAlternates(lang, "/timetable"),
  };
}

/**
 * The public timetable: pick a branch (GET `?branch=`), then narrow it by level and
 * subject. The heading is part of the prerendered shell; the picker, the filters and the
 * groups read the query, so they stream in inside <Suspense>.
 */
export default async function SiteTimetable({ searchParams }: { searchParams: SearchParams }) {
  const locale = await currentLocale();
  const dict = await getDictionary(locale);
  const t = dict.site.timetable;

  return (
    <div className="relative isolate">
      <div
        aria-hidden
        className="pointer-events-none absolute inset-x-0 top-0 -z-10 h-80 bg-[radial-gradient(ellipse_55%_80%_at_50%_0%,rgba(247,148,29,.14),transparent_70%)] dark:bg-[radial-gradient(ellipse_55%_80%_at_50%_0%,rgba(142,74,34,.3),transparent_70%)]"
      />
      <div className="mx-auto w-full max-w-[1100px] px-5 pt-14 pb-24 md:pt-20">
        <h1 className="font-(family-name:--font-aref-ruqaa) text-[clamp(44px,6vw,72px)] leading-[1.1] font-bold">
          {t.title}
        </h1>
        <p className="mt-4 mb-10 max-w-[46ch] text-lg leading-[1.85] text-[#6B4A33] dark:text-cream/70">
          {t.lead}
        </p>
        <Suspense fallback={<TimetableFallback />}>
          <TimetableResults searchParams={searchParams} locale={locale} t={t} />
        </Suspense>
      </div>
    </div>
  );
}

async function TimetableResults({
  searchParams,
  locale,
  t,
}: {
  searchParams: SearchParams;
  locale: Locale;
  t: Dictionary["site"]["timetable"];
}) {
  const [raw, branches] = await Promise.all([searchParams, getSiteBranches()]);
  // The branch first (its groups are loaded per branch), then the level and subject,
  // which must be among that branch's visible groups.
  const { branch } = parseSiteFilters(raw, branches, () => ({ subjectIds: [], levelIds: [] }));
  const groups = branch ? await getSiteTimetable(branch.id) : [];
  const levels = timetableLevels(groups);
  const subjects = timetableSubjects(groups, locale);
  const filters = parseSiteFilters(raw, branches, () => ({
    subjectIds: subjects.map((s) => s.id),
    levelIds: levels.map((l) => l.id),
  }));

  const action = localizePath(locale, "/timetable");
  const fields: FilterField[] = [
    {
      name: "level",
      label: t.level,
      value: filters.levelId ?? "",
      allLabel: t.allLevels,
      options: levels.map((l) => ({ value: l.id, label: localName(l, locale) })),
    },
    {
      name: "subject",
      label: t.subject,
      value: filters.subjectId ?? "",
      allLabel: t.allSubjects,
      options: subjects.map((s) => ({ value: s.id, label: localName(s, locale) })),
    },
  ];
  const timetable = <Timetable groups={groups} filters={filters} locale={locale} t={t} />;

  return (
    <div className="flex flex-col gap-10">
      <TimetableBranches
        branches={branches}
        current={branch?.code ?? null}
        action={action}
        locale={locale}
        t={t}
      />
      {!branch ? null : groups.length > 0 ? (
        <FilterBar
          action={action}
          fields={fields}
          hidden={[{ name: "branch", value: branch.code }]}
          t={{ filter: t.filter }}
        >
          {timetable}
        </FilterBar>
      ) : (
        timetable
      )}
    </div>
  );
}

/** Holds the space of the branch picker and the first rows while they stream in. */
function TimetableFallback() {
  return (
    <div aria-hidden className="flex flex-col gap-10">
      <div className="flex flex-wrap gap-3">
        {[0, 1].map((i) => (
          <div
            key={i}
            className="h-10 w-32 rounded-full bg-brown-500/[.06] motion-safe:animate-pulse dark:bg-cream/[.06]"
          />
        ))}
      </div>
      <div className="h-48 rounded-2xl bg-brown-500/[.06] motion-safe:animate-pulse dark:bg-cream/[.06]" />
    </div>
  );
}
