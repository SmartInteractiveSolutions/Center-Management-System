import { MAX_RECIPIENTS, type SheetTable } from "./recipients";

export type { SheetTable };

export class SheetError extends Error {
  constructor(public readonly code: "unsupported" | "empty" | "tooBig") {
    super(code);
    this.name = "SheetError";
  }
}

/** Reads a `.csv` or `.xlsx` into text cells. Runs in the browser and on the server. */
export async function readSheet(file: { name: string; bytes: ArrayBuffer }): Promise<SheetTable> {
  const name = file.name.toLowerCase();
  let grid: string[][];
  if (name.endsWith(".csv")) grid = parseCsv(new TextDecoder("utf-8").decode(file.bytes));
  else if (name.endsWith(".xlsx")) grid = await readXlsx(file.bytes);
  else throw new SheetError("unsupported");
  return toTable(grid);
}

function toTable(grid: string[][]): SheetTable {
  const rows = grid.map((r) => r.map((c) => c.trim()));
  while (rows.length > 0 && rows[rows.length - 1].every((c) => c === "")) rows.pop();
  if (rows.length < 2) throw new SheetError("empty");
  if (rows.length - 1 > MAX_RECIPIENTS) throw new SheetError("tooBig");
  const width = Math.max(...rows.map((r) => r.length));
  const pad = (r: string[]) => (r.length < width ? [...r, ...Array<string>(width - r.length).fill("")] : r);
  const [headers, ...data] = rows.map(pad);
  return { headers, rows: data };
}

function parseCsv(input: string): string[][] {
  const text = input.charCodeAt(0) === 0xfeff ? input.slice(1) : input;
  const delimiter = detectDelimiter(text);
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else inQuotes = false;
      } else field += ch;
    } else if (ch === '"') inQuotes = true;
    else if (ch === delimiter) {
      row.push(field);
      field = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else field += ch;
  }
  if (field !== "" || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}

/** Comma or semicolon, whichever the header line (outside quotes) uses more. */
function detectDelimiter(text: string): "," | ";" {
  let commas = 0;
  let semis = 0;
  let inQuotes = false;
  for (const ch of text) {
    if (ch === '"') inQuotes = !inQuotes;
    else if (!inQuotes) {
      if (ch === "\n" || ch === "\r") break;
      if (ch === ",") commas++;
      else if (ch === ";") semis++;
    }
  }
  return semis > commas ? ";" : ",";
}

async function readXlsx(bytes: ArrayBuffer): Promise<string[][]> {
  const { default: ExcelJS } = await import("exceljs");
  const workbook = new ExcelJS.Workbook();
  try {
    await workbook.xlsx.load(bytes);
  } catch {
    throw new SheetError("unsupported");
  }
  const sheet = workbook.worksheets[0];
  if (!sheet) throw new SheetError("empty");
  const grid: string[][] = [];
  for (let r = 1; r <= sheet.rowCount; r++) {
    const row = sheet.getRow(r);
    const cells: string[] = [];
    for (let c = 1; c <= sheet.columnCount; c++) cells.push(cellText(row.getCell(c).value));
    grid.push(cells);
  }
  return grid;
}

function cellText(v: unknown): string {
  if (v === null || v === undefined) return "";
  if (typeof v === "string") return v;
  if (typeof v === "number") return Number.isInteger(v) ? v.toFixed(0) : String(v);
  if (typeof v === "boolean") return v ? "TRUE" : "FALSE";
  if (v instanceof Date) return v.toISOString();
  if (typeof v === "object") {
    const o = v as { richText?: { text: string }[]; text?: unknown; result?: unknown };
    if (Array.isArray(o.richText)) return o.richText.map((t) => t.text).join("");
    if (o.result !== undefined) return cellText(o.result);
    if (o.text !== undefined) return cellText(o.text);
  }
  return "";
}
