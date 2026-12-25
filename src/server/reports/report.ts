import { chargeLabelText, cairoDateTime, dueDateText, monthName } from "@/components/payments/labels";
import type { Db } from "@/db/types";
import type { Locale } from "@/i18n/config";
import { formatList } from "@/i18n/format";
import type { Dictionary } from "@/i18n/get-dictionary";
import { interpolate } from "@/i18n/interpolate";
import { localName } from "@/i18n/local-name";
import { cairoDate } from "@/lib/cairo-today";
import { groupDisplayName } from "@/lib/group-name";
import { can, type PermissionHolder } from "@/lib/permissions";
import { firstParam, type SearchParamsRecord } from "@/lib/query";
import { isAllCentersRole } from "@/lib/roles";
import type { Actor } from "../actor";
import type { CenterScope } from "../scope";
import { isIsoDate } from "../students/enrollments";
import {
  absenceReport,
  attendanceRate,
  debtsReport,
  incomeReport,
  overviewReport,
  paymentsReport,
  type IncomeGroupRow,
  type ReportOptions,
} from "./reads";

// A report as tables of plain values: the page and the Excel file show the very same ones.

export const REPORT_VIEWS = ["payments", "debts", "income", "absence", "overview"] as const;
export type ReportView = (typeof REPORT_VIEWS)[number];

/** Money is piasters, a percent is 0–1. Null is an empty cell. */
export type CellKind = "text" | "money" | "number" | "percent";
export type Cell = string | number | null;
export type ReportColumn = { label: string; kind: CellKind };
export type ReportRow = { cells: Cell[]; studentId?: string };
export type ReportSection = {
  title: string | null;
  columns: ReportColumn[];
  rows: ReportRow[];
  /** One cell for each column. */
  total: Cell[] | null;
  /** The column whose cell opens the student. */
  linkColumn?: number;
};
export type ReportFigure = { label: string; value: number | null; kind: CellKind };
export type Report = {
  view: ReportView;
  title: string;
  /** The days it covers, in words. */
  period: string;
  /** What it was narrowed to, in words. */
  narrowed: string[];
  note: string;
  figures: ReportFigure[];
  sections: ReportSection[];
};

export type ReportQuery = {
  view: ReportView;
  /** Null only for debts: since the start. */
  from: string | null;
  to: string;
  teacher: string;
  level: string;
  group: string;
  search: string;
  /** Debts: leave out stopped and deleted students. */
  activeOnly: boolean;
  /** Absence: the fewest absences to list. */
  min: number;
};

/** The reports someone may open, in the tabs' order. */
export function reportViews(p: PermissionHolder): ReportView[] {
  const money = can(p, "financialReports.view");
  const absence = can(p, "attendanceReports.view");
  return REPORT_VIEWS.filter((v) =>
    v === "absence" ? absence : v === "overview" ? money && absence && isAllCentersRole(p.role) : money,
  );
}

/**
 * The page's address as a query: an unknown or forbidden report is the first allowed one, a bad
 * date its default (today for payments, all time for debts, this month for the rest), and an id
 * that isn't one of the choices is no filter. Null when no report is allowed.
 */
export function parseReportQuery(
  sp: SearchParamsRecord,
  p: PermissionHolder,
  options: ReportOptions,
  now: Date,
): ReportQuery | null {
  const views = reportViews(p);
  const view = views.find((v) => v === firstParam(sp, "view")) ?? views[0];
  if (!view) return null;
  const today = cairoDate(now);
  const date = (name: string) => {
    const v = firstParam(sp, name);
    return isIsoDate(v) ? v : null;
  };
  let to = date("to") ?? today;
  let from = date("from") ?? (view === "payments" ? to : view === "debts" ? null : `${to.slice(0, 7)}-01`);
  if (from !== null && from > to) [from, to] = [to, from];
  const id = (name: string, list: { id: string }[]) => {
    const v = firstParam(sp, name);
    return view !== "overview" && list.some((x) => x.id === v) ? v : "";
  };
  const min = Number.parseInt(firstParam(sp, "min"), 10);
  return {
    view,
    from,
    to,
    teacher: id("teacher", options.teachers),
    level: id("level", options.levels),
    group: id("group", options.groups),
    search: view === "payments" ? firstParam(sp, "q").slice(0, 80) : "",
    activeOnly: view === "debts" && firstParam(sp, "active") === "1",
    min: view === "absence" ? (Number.isNaN(min) ? 1 : Math.min(999, Math.max(0, min))) : 1,
  };
}

/** The query as address parameters, for the Excel link. */
export function reportParams(q: ReportQuery): Record<string, string> {
  return {
    view: q.view,
    from: q.from ?? "",
    to: q.to,
    teacher: q.teacher,
    level: q.level,
    group: q.group,
    q: q.search,
    active: q.activeOnly ? "1" : "",
    min: q.view === "absence" ? String(q.min) : "",
  };
}

const sumOf = <T>(rows: readonly T[], pick: (r: T) => number) => rows.reduce((n, r) => n + pick(r), 0);

/** Reads the report asked for and lays it out in the reader's language. The reads check permissions. */
export async function loadReport(
  db: Db,
  actor: Actor,
  scope: CenterScope,
  q: ReportQuery,
  options: ReportOptions,
  dict: Dictionary,
  locale: Locale,
  now: Date,
): Promise<Report> {
  const t = dict.reports;
  const c = t.col;
  const text = (label: string): ReportColumn => ({ label, kind: "text" });
  const money = (label: string): ReportColumn => ({ label, kind: "money" });
  const number = (label: string): ReportColumn => ({ label, kind: "number" });
  const percent = (label: string): ReportColumn => ({ label, kind: "percent" });
  const manyBranches = scope.kind === "all";
  const branchColumn = manyBranches ? [text(c.branch)] : [];
  const branchCell = (b: { name: string; nameEn: string | null }) => (manyBranches ? [localName(b, locale)] : []);
  const gap = manyBranches ? [null] : [];

  const filter = { teacherId: q.teacher, levelId: q.level, groupId: q.group };
  const teacher = options.teachers.find((x) => x.id === q.teacher);
  const level = options.levels.find((x) => x.id === q.level);
  const group = options.groups.find((x) => x.id === q.group);
  const narrowedToGroups = Boolean(teacher || level || group);
  const narrowed = [
    teacher ? localName(teacher, locale) : null,
    level ? localName(level, locale) : null,
    group ? groupDisplayName(group.group, locale) : null,
    q.search ? `"${q.search}"` : null,
    q.activeOnly ? t.activeOnly : null,
  ].filter((x) => x !== null);
  const head = {
    view: q.view,
    title: t.views[q.view],
    period:
      q.from === null
        ? interpolate(t.until, { to: dueDateText(q.to, locale) })
        : q.from === q.to
          ? dueDateText(q.to, locale)
          : interpolate(t.between, { from: dueDateText(q.from, locale), to: dueDateText(q.to, locale) }),
    narrowed,
  };
  const range = { from: q.from ?? q.to, to: q.to };

  switch (q.view) {
    case "payments": {
      const rows = await paymentsReport(db, actor, scope, { ...range, ...filter, search: q.search });
      const total = sumOf(rows, (r) => r.amount);
      return {
        ...head,
        note: narrowedToGroups ? t.notes.paymentsNarrowed : t.notes.payments,
        figures: [
          { label: t.figures.received, value: total, kind: "money" },
          { label: t.figures.receipts, value: rows.length, kind: "number" },
        ],
        sections: [
          {
            title: null,
            columns: [text(c.receipt), text(c.time), text(c.student), text(c.code), text(c.paidFor), money(c.amount), text(c.receivedBy), ...branchColumn],
            linkColumn: 2,
            rows: rows.map((r) => {
              const at = cairoDateTime(r.receivedAt, locale);
              const paidFor = r.paidFor.map((l) => chargeLabelText(l, locale));
              return {
                studentId: r.studentId,
                cells: [
                  String(r.receiptNo),
                  `${at.date} ${at.time}`,
                  r.studentName,
                  r.studentCode,
                  formatList(r.credit > 0 ? [...paidFor, t.credit] : paidFor, locale),
                  r.amount,
                  r.receivedBy,
                  ...branchCell(r.branch),
                ],
              };
            }),
            total: rows.length ? [t.total, null, null, null, null, total, null, ...gap] : null,
          },
        ],
      };
    }

    case "debts": {
      const sections = await debtsReport(db, actor, scope, { from: q.from, to: q.to, activeOnly: q.activeOnly, ...filter });
      const all = sections.flatMap((s) => s.rows);
      const phones = can(actor, "students.view");
      return {
        ...head,
        note: t.notes.debts,
        figures: [
          { label: t.figures.remaining, value: sumOf(all, (r) => r.remaining), kind: "money" },
          { label: t.figures.debtors, value: new Set(all.map((r) => r.studentId)).size, kind: "number" },
        ],
        sections: sections.map((s) => {
          const name = s.group ? groupDisplayName(s.group, locale) : interpolate(t.oneOff, { title: s.title ?? "" });
          return {
            title: manyBranches ? `${localName(s.branch, locale)}: ${name}` : name,
            columns: [
              text(c.student),
              text(c.code),
              ...(phones ? [text(c.parentPhone)] : []),
              money(c.required),
              money(c.paid),
              money(c.remaining),
              text(c.state),
            ],
            linkColumn: 0,
            rows: s.rows.map((r) => ({
              studentId: r.studentId,
              cells: [
                r.name,
                r.code,
                ...(phones ? [r.parentPhone] : []),
                r.required,
                r.paid,
                r.remaining,
                r.state === "active" ? null : t.state[r.state],
              ],
            })),
            total: [
              t.total,
              null,
              ...(phones ? [null] : []),
              sumOf(s.rows, (r) => r.required),
              sumOf(s.rows, (r) => r.paid),
              sumOf(s.rows, (r) => r.remaining),
              null,
            ],
          };
        }),
      };
    }

    case "income": {
      const r = await incomeReport(db, actor, scope, { ...range, ...filter });
      const collected = sumOf(r.groups, (g) => g.collected);
      const moneyColumns = [money(c.collected), money(c.outstanding)];
      // Groups added up under their teacher or level; one-off fees belong to neither.
      const addedUp = (title: string, label: string, list: ReportOptions["teachers"], of: (g: IncomeGroupRow) => string | null): ReportSection => ({
        title,
        columns: [text(label), ...moneyColumns, ...branchColumn],
        rows: list.flatMap((x) => {
          const mine = r.groups.filter((g) => of(g) === x.id);
          if (mine.length === 0) return [];
          return [
            {
              cells: [localName(x, locale), sumOf(mine, (g) => g.collected), sumOf(mine, (g) => g.outstanding), ...branchCell(x.branch)],
            },
          ];
        }),
        total: null,
      });
      const sections: ReportSection[] = [
        {
          title: t.byGroup,
          columns: [text(c.group), ...moneyColumns, ...branchColumn],
          rows: r.groups.map((g) => ({
            cells: [g.group ? groupDisplayName(g.group, locale) : t.oneOffAll, g.collected, g.outstanding, ...branchCell(g.branch)],
          })),
          total: r.groups.length ? [t.total, collected, r.outstanding, ...gap] : null,
        },
        addedUp(t.byTeacher, c.teacher, options.teachers, (g) => g.teacherId),
        addedUp(t.byLevel, c.level, options.levels, (g) => g.levelId),
        {
          title: t.byDate,
          columns: [text(c.date), money(c.received), ...(r.refunded === null ? [] : [money(c.refunded)])],
          rows: r.byDate.map((d) => ({
            cells: [
              d.key.length === 7 ? monthName(d.key, locale) : dueDateText(d.key, locale),
              d.received,
              ...(r.refunded === null ? [] : [d.refunded]),
            ],
          })),
          total: r.byDate.length ? [t.total, r.received, ...(r.refunded === null ? [] : [r.refunded])] : null,
        },
      ];
      return {
        ...head,
        note: narrowedToGroups ? t.notes.incomeNarrowed : t.notes.income,
        figures: [
          { label: t.figures.received, value: r.received, kind: "money" },
          ...(r.refunded === null
            ? []
            : ([
                { label: t.figures.refunded, value: r.refunded, kind: "money" },
                { label: t.figures.unspent, value: r.unspent, kind: "money" },
              ] satisfies ReportFigure[])),
          { label: t.figures.outstanding, value: r.outstanding, kind: "money" },
        ],
        sections: sections.filter((s) => s.rows.length > 0),
      };
    }

    case "absence": {
      const rows = await absenceReport(db, actor, scope, { ...range, ...filter, min: q.min });
      const phones = can(actor, "students.view");
      const all = {
        present: sumOf(rows, (r) => r.present),
        late: sumOf(rows, (r) => r.late),
        absent: sumOf(rows, (r) => r.absent),
      };
      return {
        ...head,
        note: interpolate(t.notes.absence, { min: q.min }),
        figures: [
          { label: t.figures.students, value: new Set(rows.map((r) => r.studentId)).size, kind: "number" },
          { label: t.figures.absences, value: all.absent, kind: "number" },
        ],
        sections: [
          {
            title: null,
            columns: [
              text(c.student),
              text(c.code),
              ...(phones ? [text(c.parentPhone)] : []),
              text(c.group),
              number(c.absent),
              number(c.present),
              number(c.late),
              number(c.excused),
              percent(c.rate),
              ...branchColumn,
            ],
            linkColumn: 0,
            rows: rows.map((r) => ({
              studentId: r.studentId,
              cells: [
                r.name,
                r.code,
                ...(phones ? [r.parentPhone] : []),
                groupDisplayName(r.group, locale),
                r.absent,
                r.present,
                r.late,
                r.excused,
                attendanceRate(r),
                ...branchCell(r.branch),
              ],
            })),
            total: null,
          },
        ],
      };
    }

    case "overview": {
      const rows = await overviewReport(db, actor, range, cairoDate(now));
      const total = {
        students: sumOf(rows, (r) => r.students),
        groups: sumOf(rows, (r) => r.groups),
        received: sumOf(rows, (r) => r.received),
        owed: sumOf(rows, (r) => r.owed),
        rate: attendanceRate({
          present: sumOf(rows, (r) => r.present),
          late: sumOf(rows, (r) => r.late),
          absent: sumOf(rows, (r) => r.absent),
        }),
      };
      return {
        ...head,
        note: t.notes.overview,
        figures: [
          { label: t.figures.received, value: total.received, kind: "money" },
          { label: t.figures.owed, value: total.owed, kind: "money" },
          { label: t.figures.students, value: total.students, kind: "number" },
          { label: t.figures.rate, value: total.rate, kind: "percent" },
        ],
        sections: [
          {
            title: null,
            columns: [text(c.branch), number(c.students), number(c.groups), money(c.received), money(c.owed), percent(c.rate)],
            rows: rows.map((r) => ({
              cells: [localName(r.branch, locale), r.students, r.groups, r.received, r.owed, attendanceRate(r)],
            })),
            total: rows.length ? [t.allBranches, total.students, total.groups, total.received, total.owed, total.rate] : null,
          },
        ],
      };
    }
  }
}
