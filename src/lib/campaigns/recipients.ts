import { toWesternDigits } from "@/lib/digits";
import { normalizeEgyptianMobile } from "@/lib/phone";

export const MAX_RECIPIENTS = 5000;

const NAME_MAX = 80;

/** "اسم" (name) as code points: no Arabic text outside the dictionaries. */
const ARABIC_NAME = String.fromCharCode(0x0627, 0x0633, 0x0645);
const ARABIC_THE_NAME = String.fromCharCode(0x0627, 0x0644) + ARABIC_NAME;
/** Whole words only: `name`, `first_name`, `اسم`, `الاسم`, but not `username` or `filename`. */
const NAME_HEADER = new RegExp(`(?<![\\p{L}\\p{N}])(?:name|${ARABIC_THE_NAME}|${ARABIC_NAME})(?![\\p{L}\\p{N}])`, "iu");

/**
 * An Egyptian mobile as `01XXXXXXXXX` from whatever a spreadsheet made of it, or null.
 * Handles lost leading zeros, a missing `+`, `+20` / `0020`, separators, Arabic digits,
 * numbers stored as numbers and Excel's scientific text (`1.012345678E9`).
 */
export function toCampaignMobile(raw: unknown): string | null {
  let s: string;
  if (typeof raw === "number") {
    if (!Number.isFinite(raw) || raw < 0) return null;
    s = Number.isInteger(raw) ? String(Math.round(raw)) : "";
    if (!s) return null;
  } else if (typeof raw === "string") {
    s = toWesternDigits(raw).trim();
  } else {
    return null;
  }
  if (!s) return null;

  const sci = /^(\d)(?:\.(\d+))?e\+?(\d+)$/i.exec(s);
  if (sci) {
    // Only when the mantissa carries every digit: "1.01E+09" has lost digits and is refused.
    const digits = sci[1] + (sci[2] ?? "");
    if (digits.length !== Number(sci[3]) + 1) return null;
    s = digits;
  } else if (/^\d+\.0+$/.test(s)) {
    s = s.replace(/\.0+$/, "");
  }

  s = s.replace(/[\s\-()\u00a0\u200e\u200f\u202a-\u202c]/g, "");
  if (s.includes(".")) {
    // A dot only separates digit groups of 3-4 digits ("010.1234.5678"); anything else is a decimal.
    const groups = s.split(".");
    if (!groups.every((g, i) => (i === 0 ? /^\+?\d{2,4}$/ : /^\d{3,4}$/).test(g))) return null;
    s = groups.join("");
  }
  if (s.startsWith("+20")) s = `0${s.slice(3)}`;
  else if (s.startsWith("0020")) s = `0${s.slice(4)}`;
  else if (/^20\d{10}$/.test(s)) s = `0${s.slice(2)}`;
  else if (/^1\d{9}$/.test(s)) s = `0${s}`;

  return normalizeEgyptianMobile(s);
}

export type SheetTable = { headers: string[]; rows: string[][] };

/** The phone column is the one where most cells are mobiles; the name column is found by its header. */
export function guessColumns(headers: string[], rows: string[][]): { phone: number | null; name: number | null } {
  let phone: number | null = null;
  let best = 0;
  for (let c = 0; c < headers.length; c++) {
    let filled = 0;
    let passing = 0;
    for (const row of rows) {
      const v = (row[c] ?? "").trim();
      if (!v) continue;
      filled++;
      if (toCampaignMobile(v)) passing++;
    }
    if (passing > best && passing * 2 >= filled) {
      best = passing;
      phone = c;
    }
  }
  const nameIdx = headers.findIndex((h, i) => i !== phone && NAME_HEADER.test(h));
  return { phone, name: nameIdx === -1 ? null : nameIdx };
}

export type SkippedRow = { row: number; value: string; reason: "notMobile" | "duplicate" | "empty" };

/** Cleans, de-duplicates and names the recipients. Row numbers are as Excel shows them (header = 1). */
export function buildRecipients(
  table: SheetTable,
  cols: { phone: number; name: number | null },
): { recipients: { mobile: string; name: string | null }[]; skipped: SkippedRow[] } {
  const recipients: { mobile: string; name: string | null }[] = [];
  const skipped: SkippedRow[] = [];
  const seen = new Set<string>();
  table.rows.forEach((row, i) => {
    const value = (row[cols.phone] ?? "").trim();
    const rowNumber = i + 2;
    if (!value) {
      skipped.push({ row: rowNumber, value, reason: "empty" });
      return;
    }
    const mobile = toCampaignMobile(value);
    if (!mobile) {
      skipped.push({ row: rowNumber, value, reason: "notMobile" });
      return;
    }
    if (seen.has(mobile)) {
      skipped.push({ row: rowNumber, value, reason: "duplicate" });
      return;
    }
    seen.add(mobile);
    const rawName = cols.name === null ? "" : Array.from((row[cols.name] ?? "").trim()).slice(0, NAME_MAX).join("").trim();
    recipients.push({ mobile, name: rawName || null });
  });
  return { recipients, skipped };
}
