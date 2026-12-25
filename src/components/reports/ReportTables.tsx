import Link from "next/link";
import { Table, TableBody, TableCell, TableFooter, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { localizePath, type Locale } from "@/i18n/config";
import { formatNumber } from "@/i18n/format";
import type { Dictionary } from "@/i18n/get-dictionary";
import { interpolate } from "@/i18n/interpolate";
import { formatMoneyPiasters } from "@/lib/money";
import type { Cell, CellKind, Report, ReportSection } from "@/server/reports/report";

/** The most rows of one table on the page; the Excel file has them all. */
export const PAGE_ROWS = 1000;

function cellText(value: Cell, kind: CellKind, locale: Locale): string {
  if (value === null) return "";
  if (typeof value === "string") return value;
  if (kind === "money") return formatMoneyPiasters(value, locale);
  if (kind === "percent") return `${formatNumber(Math.round(value * 100), locale)}%`;
  return formatNumber(value, locale);
}

/** A report on the page and on paper: its figures, then its tables with their totals. */
export function ReportTables({
  report,
  dict,
  locale,
  linkStudents,
}: {
  report: Report;
  dict: Dictionary;
  locale: Locale;
  /** The names open the student (`students.view`). */
  linkStudents: boolean;
}) {
  const t = dict.reports;
  return (
    <>
      <dl className="grid grid-cols-2 gap-3 md:grid-cols-4">
        {report.figures.map((f) => (
          <div key={f.label} className="flex flex-col gap-1 rounded-xl bg-card p-4 ring-1 ring-foreground/10">
            <dt className="text-sm text-muted-foreground">{f.label}</dt>
            <dd className="text-xl font-black tabular-nums">
              <bdi>{f.value === null ? "–" : cellText(f.value, f.kind, locale)}</bdi>
            </dd>
          </div>
        ))}
      </dl>
      {report.sections.every((s) => s.rows.length === 0) ? (
        <p className="rounded-xl bg-muted p-4 text-sm text-muted-foreground">{t.empty}</p>
      ) : (
        report.sections.map((s, i) => (
          <SectionTable key={i} section={s} dict={dict} locale={locale} linkStudents={linkStudents} />
        ))
      )}
    </>
  );
}

function SectionTable({
  section: s,
  dict,
  locale,
  linkStudents,
}: {
  section: ReportSection;
  dict: Dictionary;
  locale: Locale;
  linkStudents: boolean;
}) {
  const wide = (kind: CellKind, value: Cell) =>
    kind === "text" && typeof value === "string" && value.length > 24 ? "min-w-52 whitespace-normal" : "whitespace-nowrap";
  return (
    <section className="flex flex-col gap-2">
      {s.title && (
        <h2 className="font-bold break-after-avoid">
          <bdi>{s.title}</bdi>
        </h2>
      )}
      <Table>
        <TableHeader>
          <TableRow>
            {s.columns.map((c) => (
              <TableHead key={c.label} className="text-start">
                {c.label}
              </TableHead>
            ))}
          </TableRow>
        </TableHeader>
        <TableBody>
          {s.rows.slice(0, PAGE_ROWS).map((r, i) => (
            <TableRow key={i} className="break-inside-avoid">
              {r.cells.map((v, j) => {
                const shown = <bdi>{cellText(v, s.columns[j].kind, locale)}</bdi>;
                return (
                  <TableCell key={j} className={`tabular-nums ${wide(s.columns[j].kind, v)}`}>
                    {j === s.linkColumn && linkStudents && r.studentId ? (
                      <Link
                        href={localizePath(locale, `/admin/students/${r.studentId}`)}
                        prefetch={false}
                        className="font-medium underline-offset-4 hover:underline"
                      >
                        {shown}
                      </Link>
                    ) : (
                      shown
                    )}
                  </TableCell>
                );
              })}
            </TableRow>
          ))}
        </TableBody>
        {s.total && (
          // Printed once, at the end: browsers repeat a table's footer on every page.
          <TableFooter className="print:table-row-group">
            <TableRow>
              {s.total.map((v, j) => (
                <TableCell key={j} className="font-bold whitespace-nowrap tabular-nums">
                  <bdi>{cellText(v, s.columns[j].kind, locale)}</bdi>
                </TableCell>
              ))}
            </TableRow>
          </TableFooter>
        )}
      </Table>
      {s.rows.length > PAGE_ROWS && (
        <p className="text-sm text-muted-foreground">
          {interpolate(dict.reports.capped, { shown: formatNumber(PAGE_ROWS, locale), all: formatNumber(s.rows.length, locale) })}
        </p>
      )}
    </section>
  );
}
