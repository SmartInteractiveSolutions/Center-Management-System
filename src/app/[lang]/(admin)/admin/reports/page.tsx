import type { Metadata } from "next";
import { DownloadIcon } from "lucide-react";
import Link from "next/link";
import { Suspense } from "react";
import { AdminNotFound } from "@/components/AdminNotFound";
import { FilterForm, type FilterField } from "@/components/filters/FilterForm";
import { PrintButton } from "@/components/PrintButton";
import { ReportTables } from "@/components/reports/ReportTables";
import { buttonVariants } from "@/components/ui/button";
import { db } from "@/db/client";
import { DEFAULT_LOCALE, isLocale, localizePath } from "@/i18n/config";
import { currentLocale } from "@/i18n/current-locale";
import { getDictionary } from "@/i18n/get-dictionary";
import { localName } from "@/i18n/local-name";
import { groupDisplayName } from "@/lib/group-name";
import { can } from "@/lib/permissions";
import { withQuery } from "@/lib/query";
import { cn } from "@/lib/utils";
import { guardPage } from "@/server/guard";
import { reportOptions } from "@/server/reports/reads";
import { loadReport, parseReportQuery, reportParams, reportViews } from "@/server/reports/report";
import { scopeLabel } from "@/server/scope";

type Props = PageProps<"/[lang]/admin/reports">;

export async function generateMetadata({ params }: Pick<Props, "params">): Promise<Metadata> {
  const { lang } = await params;
  const dict = await getDictionary(isLocale(lang) ? lang : DEFAULT_LOCALE);
  return { title: dict.nav.items.reports };
}

/** «التقارير»: one report at a time, narrowed by the form, printed or taken as Excel. Data sits under Suspense (see layout). */
export default function ReportsPage({ searchParams }: Pick<Props, "searchParams">) {
  return (
    <div className="mx-auto flex w-full max-w-6xl flex-col gap-6 px-4 py-5 md:px-8 md:py-8 print:max-w-none print:gap-3 print:p-0">
      <Suspense fallback={<div aria-hidden className="min-h-64" />}>
        <Reports searchParams={searchParams} />
      </Suspense>
    </div>
  );
}

async function Reports({ searchParams }: Pick<Props, "searchParams">) {
  const guard = await guardPage((a) => reportViews(a).length > 0);
  if (!guard) return <AdminNotFound />;
  const { actor, scope } = guard;
  const locale = await currentLocale();
  const dict = await getDictionary(locale);
  const t = dict.reports;
  const now = new Date();
  const options = await reportOptions(db, actor, scope);
  const q = parseReportQuery(await searchParams, actor, options, now);
  if (!q) return <AdminNotFound />;
  const [report, branch] = await Promise.all([
    loadReport(db, actor, scope, q, options, dict, locale, now),
    scopeLabel(db, scope, t.allBranches, locale),
  ]);

  const base = localizePath(locale, "/admin/reports");
  const many = scope.kind === "all";
  const named = (name: string, b: { name: string; nameEn: string | null }) =>
    many ? `${name} (${localName(b, locale)})` : name;
  const dates: FilterField[] = [
    { kind: "date", name: "from", label: t.from, value: q.from ?? "" },
    { kind: "date", name: "to", label: t.to, value: q.to },
  ];
  const groupFields: FilterField[] = [
    {
      kind: "select",
      name: "teacher",
      label: t.col.teacher,
      value: q.teacher,
      any: t.anyTeacher,
      options: options.teachers.map((x) => ({ value: x.id, label: named(localName(x, locale), x.branch) })),
    },
    {
      kind: "select",
      name: "level",
      label: t.col.level,
      value: q.level,
      any: t.anyLevel,
      options: options.levels.map((x) => ({ value: x.id, label: named(localName(x, locale), x.branch) })),
    },
    {
      kind: "select",
      name: "group",
      label: t.col.group,
      value: q.group,
      any: t.anyGroup,
      options: options.groups.map((x) => ({ value: x.id, label: named(groupDisplayName(x.group, locale), x.branch) })),
    },
  ];
  const fields: FilterField[] = {
    payments: [...dates, ...groupFields, { kind: "text" as const, name: "q", label: t.search, value: q.search }],
    debts: [...dates, ...groupFields, { kind: "check" as const, name: "active", label: t.activeOnly, checked: q.activeOnly }],
    income: [...dates, ...groupFields],
    absence: [...dates, ...groupFields, { kind: "number" as const, name: "min", label: t.min, value: String(q.min), min: 0 }],
    overview: dates,
  }[q.view];

  return (
    <>
      <div className="flex flex-wrap items-start justify-between gap-3 print:hidden">
        <div>
          <h1 className="text-2xl font-black">{dict.nav.items.reports}</h1>
          <p className="text-sm text-muted-foreground">{t.intro}</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <PrintButton label={t.print} />
          <a href={withQuery("/api/reports", reportParams(q))} download className={buttonVariants({ variant: "outline" })}>
            <DownloadIcon aria-hidden />
            {t.excel}
          </a>
        </div>
      </div>
      <nav aria-label={t.tabs} className="flex flex-wrap gap-2 print:hidden">
        {reportViews(actor).map((v) => (
          <Link
            key={v}
            href={withQuery(base, { view: v })}
            aria-current={v === q.view ? "page" : undefined}
            className={cn(
              "rounded-full px-4 py-1.5 text-sm font-bold ring-1 ring-foreground/10",
              v === q.view ? "bg-primary text-primary-foreground" : "bg-card hover:bg-muted",
            )}
          >
            {t.views[v]}
          </Link>
        ))}
      </nav>
      <FilterForm key={JSON.stringify(q)} action={base} hidden={{ view: q.view }} submit={t.apply} fields={fields} />
      <div>
        <h2 className="text-lg font-black">{report.title}</h2>
        <p className="text-sm">
          <bdi>{q.view === "overview" ? t.allBranches : branch}</bdi> · {report.period}
          {report.narrowed.map((x) => (
            <span key={x}>
              {" · "}
              <bdi>{x}</bdi>
            </span>
          ))}
        </p>
        <p className="text-sm text-muted-foreground">{report.note}</p>
      </div>
      <ReportTables report={report} dict={dict} locale={locale} linkStudents={can(actor, "students.view")} />
    </>
  );
}
