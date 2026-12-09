import type { Metadata } from "next";
import { Suspense } from "react";
import { FilterBar, type FilterField } from "@/components/site/FilterBar";
import { TeacherGrid, branchSubjects } from "@/components/site/TeacherGrid";
import { localizePath, type Locale } from "@/i18n/config";
import { currentLocale } from "@/i18n/current-locale";
import { getDictionary, type Dictionary } from "@/i18n/get-dictionary";
import { localName } from "@/i18n/local-name";
import { siteAlternates } from "@/lib/site-url";
import { getSiteBranches, getSiteTeachers } from "@/server/site/cached";
import { parseSiteFilters } from "@/server/site/filters";

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

export async function generateMetadata(): Promise<Metadata> {
  const lang = await currentLocale();
  const dict = await getDictionary(lang);
  return {
    title: dict.meta.titles.siteTeachers,
    description: dict.meta.descriptions.siteTeachers,
    // The filters never change the canonical page.
    alternates: siteAlternates(lang, "/teachers"),
  };
}

/**
 * The public teachers, filtered by branch and then subject (GET params). The heading is
 * part of the prerendered shell; the filters and the list read the query, so they stream
 * in inside <Suspense>.
 */
export default async function SiteTeachers({ searchParams }: { searchParams: SearchParams }) {
  const locale = await currentLocale();
  const dict = await getDictionary(locale);
  const t = dict.site.teachers;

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
        <Suspense fallback={<TeachersFallback />}>
          <TeachersResults searchParams={searchParams} locale={locale} t={t} />
        </Suspense>
      </div>
    </div>
  );
}

async function TeachersResults({
  searchParams,
  locale,
  t,
}: {
  searchParams: SearchParams;
  locale: Locale;
  t: Dictionary["site"]["teachers"];
}) {
  const [raw, branches, teachers] = await Promise.all([
    searchParams,
    getSiteBranches(),
    getSiteTeachers(),
  ]);
  const filters = parseSiteFilters(raw, branches, (b) => ({
    subjectIds: branchSubjects(teachers, b.id, locale).map((s) => s.id),
    levelIds: [],
  }));

  const fields: FilterField[] = [
    {
      name: "branch",
      label: t.branch,
      value: filters.branch?.code ?? "",
      allLabel: t.allBranches,
      options: branches.map((b) => ({ value: b.code, label: localName(b, locale) })),
      clears: ["subject"],
    },
  ];
  if (filters.branch) {
    fields.push({
      name: "subject",
      label: t.subject,
      value: filters.subjectId ?? "",
      allLabel: t.allSubjects,
      options: branchSubjects(teachers, filters.branch.id, locale).map((s) => ({
        value: s.id,
        label: localName(s, locale),
      })),
    });
  }

  const grid = (
    <TeacherGrid teachers={teachers} branches={branches} filters={filters} locale={locale} t={t} />
  );

  return (
    <div className="flex flex-col gap-12">
      {branches.length > 0 ? (
        <FilterBar action={localizePath(locale, "/teachers")} fields={fields} t={{ filter: t.filter }}>
          {grid}
        </FilterBar>
      ) : (
        grid
      )}
    </div>
  );
}

/** Holds the space of the filters and the first row of cards while they stream in. */
function TeachersFallback() {
  return (
    <div aria-hidden className="flex flex-col gap-12">
      <div className="h-[106px] border-y border-brown-500/20 dark:border-cream/15" />
      <div className="grid grid-cols-2 gap-x-5 sm:grid-cols-3 sm:gap-x-8 lg:grid-cols-4">
        {/* One row at each width: two, three, then four cards. */}
        {["", "", "hidden sm:block", "hidden lg:block"].map((shown, i) => (
          <div
            key={i}
            className={`${shown} aspect-[4/5] rounded-t-full rounded-b-2xl bg-brown-500/[.06] motion-safe:animate-pulse dark:bg-cream/[.06]`}
          />
        ))}
      </div>
    </div>
  );
}
