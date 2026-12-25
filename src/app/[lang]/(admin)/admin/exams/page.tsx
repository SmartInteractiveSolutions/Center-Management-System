import type { Metadata } from "next";
import { Suspense } from "react";
import { AdminNotFound } from "@/components/AdminNotFound";
import { ExamDialog } from "@/components/exams/ExamDialog";
import { ExamsTable } from "@/components/exams/ExamLists";
import { FilterForm } from "@/components/filters/FilterForm";
import { db } from "@/db/client";
import { DEFAULT_LOCALE, isLocale, localizePath } from "@/i18n/config";
import { currentLocale } from "@/i18n/current-locale";
import { formatNumber } from "@/i18n/format";
import { getDictionary } from "@/i18n/get-dictionary";
import { interpolate } from "@/i18n/interpolate";
import { cairoDate } from "@/lib/cairo-today";
import { groupDisplayName } from "@/lib/group-name";
import { can } from "@/lib/permissions";
import { firstParam } from "@/lib/query";
import { examGroupOptions, examGroups, EXAMS_LIMIT, listExams } from "@/server/exams/exams";
import { guardPage } from "@/server/guard";
import { isIsoDate } from "@/server/students/enrollments";

type Props = PageProps<"/[lang]/admin/exams">;

export async function generateMetadata({ params }: Pick<Props, "params">): Promise<Metadata> {
  const { lang } = await params;
  const dict = await getDictionary(isLocale(lang) ? lang : DEFAULT_LOCALE);
  return { title: dict.nav.items.exams };
}

/** «الامتحانات»: the exams with their figures, and «امتحان جديد». Data sits under Suspense (see layout). */
export default function ExamsPage({ searchParams }: Pick<Props, "searchParams">) {
  return (
    <div className="mx-auto flex w-full max-w-5xl flex-col gap-6 px-4 py-5 md:px-8 md:py-8">
      <Suspense fallback={<div aria-hidden className="min-h-64" />}>
        <Exams searchParams={searchParams} />
      </Suspense>
    </div>
  );
}

async function Exams({ searchParams }: Pick<Props, "searchParams">) {
  const guard = await guardPage("exams.view");
  if (!guard) return <AdminNotFound />;
  const { actor, scope } = guard;
  const locale = await currentLocale();
  const dict = await getDictionary(locale);
  const t = dict.client.exams;
  const canAdd = can(actor, "exams.add");
  const one = scope.kind === "one";

  const sp = await searchParams;
  const day = (name: string) => {
    const v = firstParam(sp, name);
    return isIsoDate(v) ? v : "";
  };
  const [from, to] = [day("from"), day("to")];
  const groups = (await examGroups(db, actor, scope))
    .map((g) => ({ value: g.id, label: groupDisplayName(g.group, locale) }))
    .sort((a, b) => a.label.localeCompare(b.label, locale));
  const asked = firstParam(sp, "group");
  const group = groups.some((g) => g.value === asked) ? asked : "";
  const [rows, options] = await Promise.all([
    listExams(db, actor, scope, { groupId: group, from, to }),
    canAdd && one ? examGroupOptions(db, actor, scope) : null,
  ]);

  return (
    <>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-black">{dict.nav.items.exams}</h1>
          <p className="text-sm text-muted-foreground">{t.intro}</p>
        </div>
        {options && <ExamDialog groups={options} today={cairoDate(new Date())} />}
      </div>
      {canAdd && !one && <p className="rounded-xl bg-muted p-4 text-sm text-muted-foreground">{t.chooseBranch}</p>}
      {groups.length > 0 && (
        <FilterForm
          key={`${group}|${from}|${to}`}
          action={localizePath(locale, "/admin/exams")}
          submit={t.apply}
          fields={[
            { kind: "select", name: "group", label: t.group, value: group, any: t.anyGroup, options: groups },
            { kind: "date", name: "from", label: t.from, value: from },
            { kind: "date", name: "to", label: t.to, value: to },
          ]}
        />
      )}
      <ExamsTable exams={rows} showBranch={!one} />
      {rows.length >= EXAMS_LIMIT && (
        <p className="text-sm text-muted-foreground">{interpolate(t.capped, { max: formatNumber(EXAMS_LIMIT, locale) })}</p>
      )}
    </>
  );
}
