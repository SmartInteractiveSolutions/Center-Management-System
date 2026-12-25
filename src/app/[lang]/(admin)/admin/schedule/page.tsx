import type { Metadata } from "next";
import { ChevronLeft, ChevronRight } from "lucide-react";
import Link from "next/link";
import { Suspense } from "react";
import { AdminNotFound } from "@/components/AdminNotFound";
import { CapacityBadge } from "@/components/groups/CapacityBadge";
import { PrintButton } from "@/components/PrintButton";
import { Badge } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/button";
import { db } from "@/db/client";
import { DEFAULT_LOCALE, isLocale, localizePath } from "@/i18n/config";
import { currentLocale } from "@/i18n/current-locale";
import { formatDate, formatTime, formatWeekday } from "@/i18n/format";
import { getDictionary } from "@/i18n/get-dictionary";
import { localName } from "@/i18n/local-name";
import { addDays, cairoDate } from "@/lib/cairo-today";
import type { Weekday } from "@/lib/schedule";
import { cn } from "@/lib/utils";
import { guardPage } from "@/server/guard";
import { daySchedule, weekOf } from "@/server/setup/schedule";
import { isIsoDate } from "@/server/students/enrollments";

type Props = PageProps<"/[lang]/admin/schedule">;

export async function generateMetadata({ params }: Pick<Props, "params">): Promise<Metadata> {
  const { lang } = await params;
  const dict = await getDictionary(isLocale(lang) ? lang : DEFAULT_LOCALE);
  return { title: dict.nav.items.todaySchedule };
}

/** «جدول اليوم»: one day's classes, with the week's days to move between. Data sits under Suspense (see layout). */
export default function SchedulePage({ searchParams }: Pick<Props, "searchParams">) {
  return (
    <div className="mx-auto flex w-full max-w-4xl flex-col gap-6 px-4 py-5 md:px-8 md:py-8">
      <Suspense fallback={<div aria-hidden className="min-h-64" />}>
        <Schedule searchParams={searchParams} />
      </Suspense>
    </div>
  );
}

const STATE_CLASS = {
  now: "bg-primary/10 ring-2 ring-primary/50",
  next: "bg-card ring-1 ring-foreground/10",
  done: "bg-muted/50 ring-1 ring-foreground/5",
} as const;

async function Schedule({ searchParams }: Pick<Props, "searchParams">) {
  const guard = await guardPage("groups.view");
  if (!guard) return <AdminNotFound />;
  const { actor, scope } = guard;
  const locale = await currentLocale();
  const dict = await getDictionary(locale);
  const t = dict.schedule;

  const { day } = await searchParams;
  const now = new Date();
  const today = cairoDate(now);
  const date = typeof day === "string" && isIsoDate(day) ? day : today;
  const rows = await daySchedule(db, actor, scope, date, now);

  const at = (d: string) => new Date(`${d}T12:00:00Z`);
  const weekday = (d: string) => formatWeekday(at(d).getUTCDay() as Weekday, locale);
  const href = (d: string) => localizePath(locale, d === today ? "/admin/schedule" : `/admin/schedule?day=${d}`);
  const arrow = cn(buttonVariants({ variant: "outline", size: "icon" }), "shrink-0");

  return (
    <>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-black">{date === today ? dict.nav.items.todaySchedule : t.title}</h1>
          <p className="text-sm text-muted-foreground">
            {weekday(date)} · {formatDate(at(date), locale)}
          </p>
        </div>
        <PrintButton label={t.print} />
      </div>

      <nav aria-label={t.days} className="flex items-center gap-2 print:hidden">
        <Link href={href(addDays(date, -7))} aria-label={t.previousWeek} className={arrow}>
          <ChevronLeft aria-hidden className="rtl:rotate-180" />
        </Link>
        <ul className="flex min-w-0 flex-1 gap-1 overflow-x-auto rounded-lg bg-muted p-1">
          {weekOf(date).map((d) => (
            <li key={d} className="flex-1">
              <Link
                href={href(d)}
                aria-current={d === date ? "date" : undefined}
                className={cn(
                  "flex flex-col items-center rounded-md px-2.5 py-1.5 text-sm font-medium whitespace-nowrap outline-none focus-visible:ring-3 focus-visible:ring-ring/50",
                  d === date ? "bg-background text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground",
                )}
              >
                {weekday(d)}
                <span className={cn("text-xs tabular-nums", d === today && "font-black text-brand-800 dark:text-brand-300")}>
                  {d === today ? t.today : Number(d.slice(8))}
                </span>
              </Link>
            </li>
          ))}
        </ul>
        <Link href={href(addDays(date, 7))} aria-label={t.nextWeek} className={arrow}>
          <ChevronRight aria-hidden className="rtl:rotate-180" />
        </Link>
      </nav>

      {rows.length === 0 ? (
        <p className="rounded-xl bg-muted p-4 text-sm text-muted-foreground">{t.empty}</p>
      ) : (
        <ol className="flex flex-col gap-2">
          {rows.map((r) => (
            <li
              key={r.groupId}
              className={cn(
                "flex flex-wrap items-center gap-x-4 gap-y-2 rounded-xl p-4 print:break-inside-avoid",
                STATE_CLASS[r.state ?? "next"],
              )}
            >
              <bdi dir="ltr" className="w-20 shrink-0 text-center font-black tabular-nums">
                {formatTime(r.startTime, locale)}
                <span className="block text-xs font-normal text-muted-foreground">{formatTime(r.endTime, locale)}</span>
              </bdi>
              <div className="me-auto flex min-w-0 flex-col gap-0.5">
                <Link
                  href={localizePath(locale, `/admin/groups/${r.groupId}`)}
                  className="font-bold underline-offset-4 hover:underline"
                >
                  <bdi>{localName(r.subject!, locale)}</bdi>
                  {" – "}
                  <bdi>{localName(r.level!, locale)}</bdi>
                </Link>
                <span className="text-sm text-muted-foreground">
                  <bdi>{localName(r.teacher!, locale)}</bdi>
                  {" · "}
                  {t.room} <bdi>{r.room.name}</bdi>
                  {scope.kind === "all" && (
                    <>
                      {" · "}
                      <bdi>{localName({ name: r.branchName, nameEn: r.branchNameEn }, locale)}</bdi>
                    </>
                  )}
                </span>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {r.session && (
                  <Link
                    href={localizePath(locale, `/admin/attendance/${r.session.id}`)}
                    className="text-sm font-medium underline underline-offset-4 print:no-underline"
                  >
                    {r.session.closed ? t.attendanceClosed : t.attendanceOpen}
                  </Link>
                )}
                <CapacityBadge
                  enrolled={r.enrolled}
                  capacity={r.room.capacity}
                  locale={locale}
                  t={dict.client.groups}
                />
                {r.state && (
                  <Badge variant={r.state === "now" ? "default" : "outline"} className="print:hidden">
                    {t.state[r.state]}
                  </Badge>
                )}
              </div>
            </li>
          ))}
        </ol>
      )}
    </>
  );
}
