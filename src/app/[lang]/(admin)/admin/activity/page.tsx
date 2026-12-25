import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { activityFacts, activityHref, activityTitle } from "@/components/activity/describe";
import { AdminNotFound } from "@/components/AdminNotFound";
import { FilterForm } from "@/components/filters/FilterForm";
import { cairoDateTime } from "@/components/payments/labels";
import { buttonVariants } from "@/components/ui/button";
import { db } from "@/db/client";
import { DEFAULT_LOCALE, isLocale, localizePath } from "@/i18n/config";
import { currentLocale } from "@/i18n/current-locale";
import { formatNumber } from "@/i18n/format";
import { getDictionary } from "@/i18n/get-dictionary";
import { interpolate } from "@/i18n/interpolate";
import { localName } from "@/i18n/local-name";
import { addDays, cairoDate } from "@/lib/cairo-today";
import { firstParam, withQuery } from "@/lib/query";
import { ACTIVITY_AREAS, ACTIVITY_PAGE, activityPeople, isActivityArea, listActivity, type ActivityArea } from "@/server/activity-reads";
import { guardPage } from "@/server/guard";
import { isIsoDate } from "@/server/students/enrollments";

type Props = PageProps<"/[lang]/admin/activity">;

export async function generateMetadata({ params }: Pick<Props, "params">): Promise<Metadata> {
  const { lang } = await params;
  const dict = await getDictionary(isLocale(lang) ? lang : DEFAULT_LOCALE);
  return { title: dict.nav.items.activityLog };
}

/** «سجل النشاط»: who did what, newest first, by day, kind and person. Data sits under Suspense (see layout). */
export default function ActivityPage({ searchParams }: Pick<Props, "searchParams">) {
  return (
    <div className="mx-auto flex w-full max-w-4xl flex-col gap-6 px-4 py-5 md:px-8 md:py-8">
      <Suspense fallback={<div aria-hidden className="min-h-64" />}>
        <Activity searchParams={searchParams} />
      </Suspense>
    </div>
  );
}

async function Activity({ searchParams }: Pick<Props, "searchParams">) {
  const guard = await guardPage("activityLog.view");
  if (!guard) return <AdminNotFound />;
  const { actor, scope } = guard;
  const locale = await currentLocale();
  const dict = await getDictionary(locale);
  const t = dict.activity;

  const sp = await searchParams;
  const today = cairoDate(new Date());
  const date = (v: string, fallback: string) => (isIsoDate(v) ? v : fallback);
  const [from, to] = [date(firstParam(sp, "from"), addDays(today, -6)), date(firstParam(sp, "to"), today)].sort();
  const kind = firstParam(sp, "area");
  const area = isActivityArea(kind) ? kind : null;
  const people = await activityPeople(db, actor, scope);
  const asked = firstParam(sp, "by");
  const by = people.some((p) => p.id === asked) ? asked : "";
  const page = Math.min(10_000, Math.max(1, Number.parseInt(firstParam(sp, "page"), 10) || 1));
  const { rows, total } = await listActivity(db, actor, scope, { from, to, area, userId: by || null, page });
  const pages = Math.max(1, Math.ceil(total / ACTIVITY_PAGE));
  const base = localizePath(locale, "/admin/activity");
  const pageHref = (n: number) => withQuery(base, { from, to, area, by, page: n > 1 ? n : null });

  return (
    <>
      <div>
        <h1 className="text-2xl font-black">{dict.nav.items.activityLog}</h1>
        <p className="text-sm text-muted-foreground">{t.intro}</p>
      </div>
      <FilterForm
        key={`${from}|${to}|${area}|${by}`}
        action={base}
        submit={t.apply}
        fields={[
          { kind: "date", name: "from", label: t.from, value: from },
          { kind: "date", name: "to", label: t.to, value: to },
          {
            kind: "select",
            name: "area",
            label: t.area,
            value: area ?? "",
            any: t.anyArea,
            options: (Object.keys(ACTIVITY_AREAS) as ActivityArea[]).map((a) => ({ value: a, label: t.areas[a] })),
          },
          {
            kind: "select",
            name: "by",
            label: t.by,
            value: by,
            any: t.anyone,
            options: people.map((p) => ({ value: p.id, label: p.name })),
          },
        ]}
      />
      {rows.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t.empty}</p>
      ) : (
        <>
          <p className="text-sm text-muted-foreground">{interpolate(t.count, { count: formatNumber(total, locale) })}</p>
          <ol className="flex flex-col gap-2">
            {rows.map((r) => {
              const at = cairoDateTime(r.at, locale);
              const facts = activityFacts(r, dict, locale);
              const href = activityHref(r);
              return (
                <li
                  key={r.id}
                  className="flex flex-col gap-0.5 rounded-lg bg-card px-3 py-2.5 text-sm ring-1 ring-foreground/10"
                >
                  <p className="font-bold">
                    {href ? (
                      <Link href={localizePath(locale, href)} prefetch={false} className="underline-offset-4 hover:underline">
                        {activityTitle(r.action, dict)}
                      </Link>
                    ) : (
                      activityTitle(r.action, dict)
                    )}
                  </p>
                  {facts.length > 0 && (
                    <p className="break-words">
                      {facts.map((f, i) => (
                        <span key={i}>
                          {i > 0 && " · "}
                          <bdi>{f}</bdi>
                        </span>
                      ))}
                    </p>
                  )}
                  <p className="text-xs text-muted-foreground">
                    {at.date} · <bdi>{at.time}</bdi> · <bdi>{r.by ?? t.system}</bdi>
                    {scope.kind === "all" && r.branchName && (
                      <>
                        {" · "}
                        <bdi>{localName({ name: r.branchName, nameEn: r.branchNameEn }, locale)}</bdi>
                      </>
                    )}
                  </p>
                </li>
              );
            })}
          </ol>
        </>
      )}
      {pages > 1 && (
        <nav aria-label={t.pages} className="flex items-center justify-between gap-3">
          {page > 1 ? (
            <Link href={pageHref(page - 1)} className={buttonVariants({ variant: "outline" })}>
              {t.newer}
            </Link>
          ) : (
            <span />
          )}
          <span className="text-sm tabular-nums">
            {interpolate(t.page, { page: formatNumber(page, locale), pages: formatNumber(pages, locale) })}
          </span>
          {page < pages ? (
            <Link href={pageHref(page + 1)} className={buttonVariants({ variant: "outline" })}>
              {t.older}
            </Link>
          ) : (
            <span />
          )}
        </nav>
      )}
    </>
  );
}
