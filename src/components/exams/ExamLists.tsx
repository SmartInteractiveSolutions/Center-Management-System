"use client";

import Link from "next/link";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { dueDateText } from "@/components/payments/labels";
import { localizePath } from "@/i18n/config";
import { formatNumber } from "@/i18n/format";
import { useI18n } from "@/i18n/I18nProvider";
import { localName } from "@/i18n/local-name";
import { scorePercent } from "@/lib/exams/score";
import { groupDisplayName } from "@/lib/group-name";
import type { ExamRow, StudentExamRow } from "@/server/exams/exams";

const linkClass = "font-bold underline underline-offset-4";

/** Exams newest first, each opening its sheet. `showGroup` is off on the group's own page. */
export function ExamsTable({
  exams,
  showGroup = true,
  showBranch = false,
}: {
  exams: ExamRow[];
  showGroup?: boolean;
  showBranch?: boolean;
}) {
  const { t, locale } = useI18n();
  const e = t.exams;
  const n = (x: number, digits?: number) => formatNumber(x, locale, digits);
  if (exams.length === 0) return <p className="text-sm text-muted-foreground">{e.empty}</p>;
  return (
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead className="text-start">{e.col.title}</TableHead>
          {showGroup && <TableHead className="text-start">{e.group}</TableHead>}
          <TableHead className="text-start">{e.date}</TableHead>
          <TableHead className="text-start">{e.col.graded}</TableHead>
          <TableHead className="text-start">{e.col.absent}</TableHead>
          <TableHead className="text-start">{e.col.average}</TableHead>
          {showBranch && <TableHead className="text-start">{e.col.branch}</TableHead>}
        </TableRow>
      </TableHeader>
      <TableBody>
        {exams.map((x) => (
          <TableRow key={x.id}>
            <TableCell className="min-w-32 whitespace-normal">
              <Link href={localizePath(locale, `/admin/exams/${x.id}`)} className={linkClass}>
                <bdi>{x.title}</bdi>
              </Link>
            </TableCell>
            {showGroup && (
              <TableCell className="min-w-48 whitespace-normal">
                <bdi>{groupDisplayName(x.group, locale)}</bdi>
              </TableCell>
            )}
            <TableCell>{dueDateText(x.date, locale)}</TableCell>
            <TableCell className="tabular-nums">{n(x.graded)}</TableCell>
            <TableCell className="tabular-nums">{n(x.absent)}</TableCell>
            <TableCell className="tabular-nums">
              {x.average === null ? "–" : <bdi dir="ltr">{`${n(Math.round(x.average * 10) / 10)} / ${n(x.maxScore)}`}</bdi>}
            </TableCell>
            {showBranch && (
              <TableCell>
                <bdi>{localName({ name: x.branchName, nameEn: x.branchNameEn }, locale)}</bdi>
              </TableCell>
            )}
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}

/** The student profile's «الدرجات» tab: every exam the student has a result in, newest first. */
export function StudentGradesTab({ rows }: { rows: StudentExamRow[] }) {
  const { t, locale } = useI18n();
  const e = t.exams;
  const n = (x: number) => formatNumber(x, locale);
  return (
    <section
      aria-labelledby="student-grades"
      className="flex flex-col gap-3 rounded-xl bg-card p-4 ring-1 ring-foreground/10"
    >
      <h2 id="student-grades" className="text-lg font-bold">
        {e.studentTitle}
      </h2>
      {rows.length === 0 ? (
        <p className="text-sm text-muted-foreground">{e.studentEmpty}</p>
      ) : (
        <ol className="flex flex-col gap-2">
          {rows.map((r) => (
            <li key={r.examId} className="flex items-center gap-3 rounded-lg bg-muted/50 px-3 py-2 text-sm">
              <span className="me-auto flex min-w-0 flex-col gap-0.5">
                <Link href={localizePath(locale, `/admin/exams/${r.examId}`)} className="font-bold underline-offset-4 hover:underline">
                  <bdi>{r.title}</bdi>
                </Link>
                <span className="text-muted-foreground">
                  {dueDateText(r.date, locale)} · <bdi>{groupDisplayName(r.group, locale)}</bdi>
                </span>
              </span>
              <span className="shrink-0 text-end font-bold tabular-nums">
                {r.score === null ? (
                  <span className="text-destructive">{e.sheet.absent}</span>
                ) : (
                  <>
                    <bdi dir="ltr">{`${n(r.score)} / ${n(r.maxScore)}`}</bdi>
                    <span className="block text-xs font-normal text-muted-foreground">
                      {n(scorePercent(r.score, r.maxScore))}%
                    </span>
                  </>
                )}
              </span>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}
