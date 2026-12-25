import ExcelJS from "exceljs";
import type { Cell, CellKind, Report } from "./report";

const FORMAT: Partial<Record<CellKind, string>> = { money: "#,##0.00", percent: "0%" };
const MAX_WIDTH = 60;

/** Money as pounds, so the sheet can add it up; text is always text, never a formula. */
const cellValue = (v: Cell, kind: CellKind): string | number | null =>
  typeof v === "number" && kind === "money" ? v / 100 : v;

/** The report as one Excel sheet: what it is, its figures, then every table with every row. */
export async function reportWorkbook(report: Report, branch: string, rtl: boolean): Promise<Uint8Array<ArrayBuffer>> {
  const wb = new ExcelJS.Workbook();
  const sheet = wb.addWorksheet(report.title.slice(0, 31), { views: [{ rightToLeft: rtl }] });
  const widths: number[] = [];

  const add = (cells: Cell[], kinds: CellKind[], bold = false, measured = true) => {
    const row = sheet.addRow(cells.map((v, i) => cellValue(v, kinds[i])));
    cells.forEach((v, i) => {
      const cell = row.getCell(i + 1);
      const format = FORMAT[kinds[i]];
      if (typeof v === "number" && format) cell.numFmt = format;
      if (bold) cell.font = { bold: true };
      if (measured) widths[i] = Math.max(widths[i] ?? 10, v === null ? 0 : String(v).length + 2);
    });
  };

  add([report.title], ["text"], true, false);
  add([[branch, report.period, ...report.narrowed].join(" · ")], ["text"], false, false);
  for (const f of report.figures) add([f.label, f.value], ["text", f.kind]);
  for (const s of report.sections) {
    sheet.addRow([]);
    if (s.title) add([s.title], ["text"], true, false);
    const kinds = s.columns.map((c) => c.kind);
    add(s.columns.map((c) => c.label), kinds.map(() => "text" as const), true);
    for (const r of s.rows) add(r.cells, kinds);
    if (s.total) add(s.total, kinds, true);
  }
  widths.forEach((w, i) => (sheet.getColumn(i + 1).width = Math.min(MAX_WIDTH, w)));

  const written = new Uint8Array(await wb.xlsx.writeBuffer());
  const bytes = new Uint8Array(written.byteLength);
  bytes.set(written);
  return bytes;
}
