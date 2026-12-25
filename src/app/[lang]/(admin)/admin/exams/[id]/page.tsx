import type { Metadata } from "next";
import { ArrowLeft } from "lucide-react";
import Link from "next/link";
import { Suspense } from "react";
import { AdminNotFound } from "@/components/AdminNotFound";
import { DeleteExam } from "@/components/exams/DeleteExam";
import { ExamDialog } from "@/components/exams/ExamDialog";
import { GradeSheet } from "@/components/exams/GradeSheet";
import { dueDateText } from "@/components/payments/labels";
import { PrintButton } from "@/components/PrintButton";
import { db } from "@/db/client";
import { DEFAULT_LOCALE, isLocale, localizePath } from "@/i18n/config";
import { currentLocale } from "@/i18n/current-locale";
import { formatNumber } from "@/i18n/format";
import { getDictionary } from "@/i18n/get-dictionary";
import { interpolate } from "@/i18n/interpolate";
import { localName } from "@/i18n/local-name";
import { cairoDate } from "@/lib/cairo-today";
import { examStats } from "@/lib/exams/score";
import { groupDisplayName } from "@/lib/group-name";
import { can, canAny } from "@/lib/permissions";
import { getExam } from "@/server/exams/exams";
import { guardPage, loadOrNull } from "@/server/guard";

type Props = PageProps<"/[lang]/admin/exams/[id]">;

export async function generateMetadata({ params }: Pick<Props, "params">): Promise<Metadata> {
  const { lang } = await params;
  const dict = await getDictionary(isLocale(lang) ? lang : DEFAULT_LOCALE);
  return { title: dict.nav.items.exams };
}

/** One exam: its figures and the grade sheet. The id is read under Suspense (see layout). */
export default function ExamPage({ params }: Pick<Props, "params">) {
  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col gap-6 px-4 py-5 md:px-8 md:py-8">
      <Suspense fallback={<div aria-hidden className="min-h-64" />}>
        <Exam params={params} />
      </Suspense>
    </div>
  );
}

async function Exam({ params }: Pick<Props, "params">) {
  const guard = await guardPage("exams.view");
  if (!guard) return <AdminNotFound />;
  const { actor, scope } = guard;
  const { id } = await params;
  const sheet = await loadOrNull(() => getExam(db, actor, scope, id));
  if (!sheet) return <AdminNotFound />;
  const { exam, rows } = sheet;
  const locale = await currentLocale();
  const t = (await getDictionary(locale)).client.exams;
  // Written in one branch only: "All branches" shows it and asks for one.
  const one = scope.kind === "one";
  const mayGrade = canAny(actor, ["exams.add", "exams.edit"]);
  const s = examStats(rows, exam.maxScore);
  const n = (x: number) => formatNumber(Math.round(x * 100) / 100, locale);
  const figures = [
    { label: t.stats.taken, value: n(s.taken) },
    { label: t.stats.absent, value: n(s.absent) },
    { label: t.stats.missing, value: n(s.missing) },
    { label: t.stats.average, value: s.average === null ? "–" : n(s.average) },
    { label: t.stats.highest, value: s.highest === null ? "–" : n(s.highest) },
    { label: t.stats.lowest, value: s.lowest === null ? "–" : n(s.lowest) },
    { label: t.stats.passed, value: n(s.passed) },
  ];

  return (
    <>
      <Link
        href={localizePath(locale, "/admin/exams")}
        className="inline-flex w-fit items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground print:hidden"
      >
        <ArrowLeft aria-hidden className="size-4 rtl:rotate-180" />
        {t.back}
      </Link>
      <header className="flex flex-wrap items-start gap-3">
        <div className="me-auto min-w-0">
          <h1 className="text-2xl font-black">
            <bdi>{exam.title}</bdi>
          </h1>
          <p className="text-sm text-muted-foreground">
            {dueDateText(exam.date, locale)} · {interpolate(t.outOf, { max: n(exam.maxScore) })}
          </p>
          <p className="text-sm">
            <Link href={localizePath(locale, `/admin/groups/${exam.groupId}`)} className="underline-offset-4 hover:underline">
              <bdi>{groupDisplayName(exam.group, locale)}</bdi>
            </Link>
            {!one && (
              <>
                {" · "}
                <bdi>{localName({ name: exam.branchName, nameEn: exam.branchNameEn }, locale)}</bdi>
              </>
            )}
          </p>
        </div>
        <div className="flex flex-wrap gap-2 print:hidden">
          <PrintButton label={t.print} />
          {one && can(actor, "exams.edit") && (
            <ExamDialog
              editing={{ id: exam.id, title: exam.title, date: exam.date, maxScore: exam.maxScore }}
              today={cairoDate(new Date())}
            />
          )}
          {one && can(actor, "exams.delete") && (
            <DeleteExam id={exam.id} title={exam.title} results={s.taken + s.absent} />
          )}
        </div>
      </header>
      {!one && mayGrade && <p className="rounded-xl bg-muted p-4 text-sm text-muted-foreground">{t.chooseBranchGrades}</p>}
      <dl aria-label={t.stats.label} className="grid grid-cols-3 gap-2 sm:grid-cols-4 md:grid-cols-7">
        {figures.map((f) => (
          <div key={f.label} className="flex flex-col rounded-lg bg-muted px-3 py-2">
            <dt className="text-xs text-muted-foreground">{f.label}</dt>
            <dd className="text-xl font-black tabular-nums">{f.value}</dd>
          </div>
        ))}
      </dl>
      <GradeSheet key={exam.id} examId={exam.id} maxScore={exam.maxScore} rows={rows} canEdit={one && mayGrade} />
    </>
  );
}
