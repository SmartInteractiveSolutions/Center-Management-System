import type { Metadata } from "next";
import { Suspense } from "react";
import { AdminNotFound } from "@/components/AdminNotFound";
import { TodayBoard } from "@/components/attendance/TodayBoard";
import { db } from "@/db/client";
import { DEFAULT_LOCALE, isLocale } from "@/i18n/config";
import { currentLocale } from "@/i18n/current-locale";
import { formatDate } from "@/i18n/format";
import { getDictionary } from "@/i18n/get-dictionary";
import { can, canAny } from "@/lib/permissions";
import { todayBoard } from "@/server/attendance/board";
import { guardPage } from "@/server/guard";

export async function generateMetadata({
  params,
}: Pick<PageProps<"/[lang]/admin/attendance">, "params">): Promise<Metadata> {
  const { lang } = await params;
  const dict = await getDictionary(isLocale(lang) ? lang : DEFAULT_LOCALE);
  return { title: dict.meta.titles.attendance };
}

/**
 * The attendance home (spec 2026-12-14-attendance-design §5.3): today's groups in the chosen
 * branch. Guards itself (see layout); everything below the shell is read per request, behind
 * the session, so nothing here is prerendered from the database.
 */
export default function AttendancePage() {
  return (
    <div className="mx-auto flex w-full max-w-4xl flex-col gap-6 px-4 py-5 md:px-8 md:py-8">
      <Suspense fallback={<div aria-hidden className="min-h-64" />}>
        <Attendance />
      </Suspense>
    </div>
  );
}

async function Attendance() {
  const guard = await guardPage((a) => canAny(a, ["attendance.add", "attendance.view"]));
  if (!guard) return <AdminNotFound />;
  const { actor, scope } = guard;
  const locale = await currentLocale();
  const t = (await getDictionary(locale)).client.attendance;

  const heading = (date?: string) => (
    <div>
      <h1 className="text-2xl font-black">{t.title}</h1>
      <p className="text-sm text-muted-foreground">
        {date ? `${formatDate(new Date(`${date}T12:00:00Z`), locale)} · ` : null}
        {t.intro}
      </p>
    </div>
  );

  // The board is one branch's: "All branches" asks for one first, as the campaign builder does.
  if (scope.kind === "all") {
    return (
      <>
        {heading()}
        <p className="rounded-xl bg-muted p-4 text-sm text-muted-foreground">{t.chooseBranch}</p>
      </>
    );
  }

  const board = await todayBoard(db, actor, scope);
  return (
    <>
      {heading(board.date)}
      <TodayBoard board={board} canAdd={can(actor, "attendance.add")} />
    </>
  );
}
