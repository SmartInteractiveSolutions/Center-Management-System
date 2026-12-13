import { toWesternDigits } from "@/lib/digits";
import { normalizeEgyptianMobile } from "@/lib/phone";

export const MAX_RECIPIENTS = 5000;
/** The typed box is read up to this many non-empty lines; the rest are left out, with a warning. */
export const MAX_TYPED_LINES = 2 * MAX_RECIPIENTS;

const NAME_MAX = 80;

/** "اسم" (name) as code points: no Arabic text outside the dictionaries. */
const ARABIC_NAME = String.fromCharCode(0x0627, 0x0633, 0x0645);
const ARABIC_THE_NAME = String.fromCharCode(0x0627, 0x0644) + ARABIC_NAME;
/** Whole words only: `name`, `first_name`, `اسم`, `الاسم`, but not `username` or `filename`. */
const NAME_HEADER = new RegExp(`(?<![\\p{L}\\p{N}])(?:name|${ARABIC_THE_NAME}|${ARABIC_NAME})(?![\\p{L}\\p{N}])`, "iu");
/** "موبايل", "تليفون", "هاتف", "واتساب" as code points, each with or without "ال". */
const ARABIC_PHONE_WORDS = [
  [0x0645, 0x0648, 0x0628, 0x0627, 0x064a, 0x0644],
  [0x062a, 0x0644, 0x064a, 0x0641, 0x0648, 0x0646],
  [0x0647, 0x0627, 0x062a, 0x0641],
  [0x0648, 0x0627, 0x062a, 0x0633, 0x0627, 0x0628],
].map((w) => String.fromCharCode(...w));
const ARABIC_THE = String.fromCharCode(0x0627, 0x0644);
/** A phone column's title, whole words only: `Phone`, `mobile`, `WhatsApp`, «رقم الموبايل»… */
const PHONE_HEADER = new RegExp(
  `(?<![\\p{L}\\p{N}])(?:phone|mobile|whatsapp|tel|(?:${ARABIC_THE})?(?:${ARABIC_PHONE_WORDS.join("|")}))(?![\\p{L}\\p{N}])`,
  "iu",
);

/**
 * Reads a number written with its country code (`+9665…`, digits only) as E.164 when it is a
 * valid mobile there, or null. The real one is `parseInternational` (libphonenumber-js): the
 * server imports it, the browser gets it from `loadInternational()`.
 */
export type InternationalParser = (candidate: string) => string | null;

/** Why a value isn't a campaign number. */
export type MobileProblem = "notMobile" | "noCountryCode" | "badInternational";
export type MobileCheck = { ok: true; mobile: string } | { ok: false; reason: MobileProblem };

const refuse = (reason: MobileProblem): MobileCheck => ({ ok: false, reason });
const E164 = /^\+[1-9]\d{6,14}$/;

let loadingInternational: Promise<InternationalParser> | null = null;

/**
 * The international parser, loaded once with a dynamic import (its metadata stays out of the
 * builder's first load). A failed load is tried again on the next call.
 */
export function loadInternational(): Promise<InternationalParser> {
  loadingInternational ??= import("./international").then(
    (m) => m.parseInternational,
    (err: unknown) => {
      loadingInternational = null;
      throw err;
    },
  );
  return loadingInternational;
}

/**
 * A campaign number from whatever a spreadsheet or a person made of it:
 * - Egyptian, as `01XXXXXXXXX`: handles lost leading zeros, a missing `+`, `+20` / `0020`,
 *   separators, Arabic digits, numbers stored as numbers and Excel's scientific text
 *   (`1.012345678E9`). Only mobiles; `+20` / `0020` always go this way.
 * - Written with `+` or `00` and another country code: read by `intl` for that country, as
 *   E.164 (`+9665…`), when it is a valid mobile there (`badInternational` otherwise, and
 *   always without `intl`).
 * - Digits that aren't Egyptian and carry no code: `noCountryCode`. Anything else: `notMobile`.
 */
export function checkCampaignMobile(raw: unknown, intl?: InternationalParser | null): MobileCheck {
  let s: string;
  if (typeof raw === "number") {
    if (!Number.isFinite(raw) || raw < 0) return refuse("notMobile");
    s = Number.isInteger(raw) ? String(Math.round(raw)) : "";
    if (!s) return refuse("notMobile");
  } else if (typeof raw === "string") {
    s = toWesternDigits(raw).trim();
  } else {
    return refuse("notMobile");
  }
  if (!s) return refuse("notMobile");

  const sci = /^(\d)(?:\.(\d+))?e\+?(\d+)$/i.exec(s);
  if (sci) {
    // Only when the mantissa carries every digit: "1.01E+09" has lost digits and is refused.
    const digits = sci[1] + (sci[2] ?? "");
    if (digits.length !== Number(sci[3]) + 1) return refuse("notMobile");
    s = digits;
  } else if (/^\d+\.0+$/.test(s)) {
    s = s.replace(/\.0+$/, "");
  }

  s = s.replace(/[\s\-()\u00a0\u200e\u200f\u202a-\u202c]/g, "");
  if (s.includes(".")) {
    // A dot only separates digit groups of 3-4 digits ("010.1234.5678"); anything else is a decimal.
    const groups = s.split(".");
    if (!groups.every((g, i) => (i === 0 ? /^\+?\d{2,4}$/ : /^\d{3,4}$/).test(g))) return refuse("notMobile");
    s = groups.join("");
  }
  // `+20` / `0020`, then the number with or without its 0 («+20 01012345678» is Egyptian too).
  if (s.startsWith("+20")) s = withTrunkZero(s.slice(3));
  else if (s.startsWith("0020")) s = withTrunkZero(s.slice(4));
  else if (s.startsWith("+") || s.startsWith("00")) return international(s.slice(s.startsWith("+") ? 1 : 2), intl);
  else if (/^20\d{10}$/.test(s)) s = `0${s.slice(2)}`;
  else if (/^1\d{9}$/.test(s)) s = `0${s}`;

  const egyptian = normalizeEgyptianMobile(s);
  if (egyptian) return { ok: true, mobile: egyptian };
  // Digits that don't start with Egypt's 0: most likely a number from abroad without its code.
  return refuse(/^[1-9]\d{7,14}$/.test(s) ? "noCountryCode" : "notMobile");
}

const withTrunkZero = (rest: string) => (rest.startsWith("0") ? rest : `0${rest}`);

function international(digits: string, intl: InternationalParser | null | undefined): MobileCheck {
  if (!/^\d+$/.test(digits)) return refuse("notMobile");
  if (!intl || !/^[1-9]\d{6,14}$/.test(digits)) return refuse("badInternational");
  const e164 = intl(`+${digits}`);
  // Never `+20`: Egyptian numbers are only ever stored as 01XXXXXXXXX.
  if (!e164 || !E164.test(e164) || e164.startsWith("+20")) return refuse("badInternational");
  return { ok: true, mobile: e164 };
}

/** `checkCampaignMobile` as the number or null. */
export function toCampaignMobile(raw: unknown, intl?: InternationalParser | null): string | null {
  const r = checkCampaignMobile(raw, intl);
  return r.ok ? r.mobile : null;
}

export type SheetTable = { headers: string[]; rows: string[][] };

/**
 * The phone column is the one where most cells are mobiles (when none is, the one titled like a
 * phone column, as in the builder's template); the name column is found by its header.
 */
export function guessColumns(
  headers: string[],
  rows: string[][],
  intl?: InternationalParser | null,
): { phone: number | null; name: number | null } {
  let phone: number | null = null;
  let best = 0;
  for (let c = 0; c < headers.length; c++) {
    let filled = 0;
    let passing = 0;
    for (const row of rows) {
      const v = (row[c] ?? "").trim();
      if (!v) continue;
      filled++;
      if (toCampaignMobile(v, intl)) passing++;
    }
    if (passing > best && passing * 2 >= filled) {
      best = passing;
      phone = c;
    }
  }
  if (phone === null) {
    const byTitle = headers.findIndex((h) => PHONE_HEADER.test(h));
    if (byTitle !== -1) phone = byTitle;
  }
  const nameIdx = headers.findIndex((h, i) => i !== phone && NAME_HEADER.test(h));
  return { phone, name: nameIdx === -1 ? null : nameIdx };
}

/**
 * A row left out, with why. `row` is the Excel row of a file (header = 1), or the line of the
 * typed box (from 1) when `typed` is set.
 */
export type SkippedRow = {
  row: number;
  value: string;
  reason: MobileProblem | "duplicate" | "empty";
  typed?: true;
};

export type Recipient = { mobile: string; name: string | null };

/**
 * The recipients kept (first one of each number wins), the rows left out, whether the kept ones
 * pass the cap, and whether the typed box had more lines than are read (`MAX_TYPED_LINES`).
 */
export type BuiltRecipients = { recipients: Recipient[]; skipped: SkippedRow[]; tooMany: boolean; typedCut: boolean };

type Candidate = {
  row: number;
  value: string;
  typed?: true;
  check: MobileCheck | { ok: false; reason: "empty" };
  name: string;
};

const cutName = (name: string) => Array.from(name.trim()).slice(0, NAME_MAX).join("").trim();

function fileCandidates(
  table: SheetTable,
  cols: { phone: number; name: number | null },
  intl: InternationalParser | null | undefined,
): Candidate[] {
  return table.rows.map((row, i) => {
    const value = (row[cols.phone] ?? "").trim();
    return {
      row: i + 2,
      value,
      check: value ? checkCampaignMobile(value, intl) : { ok: false, reason: "empty" },
      name: cols.name === null ? "" : (row[cols.name] ?? ""),
    };
  });
}

const DIGIT = "0-9\\u0660-\\u0669\\u06f0-\\u06f9";
/** A number as typed: an optional `(` / `+`, then digits with spaces, dashes, dots or brackets between them. */
const NUMBER_RUN = new RegExp(`\\(?\\+?\\(?[${DIGIT}](?:[${DIGIT} \\u00a0().\\-]*[${DIGIT}])?`, "g");
const DIGITS = new RegExp(`[${DIGIT}]`, "g");
/** Separators and brackets around a typed name: spaces, commas (the Arabic one too), dashes, colons, quotes. */
const NAME_EDGES = /^[\s,\u060c;\u061b:|\-\u2013\u2014()[\]"'\u00ab\u00bb]+|[\s,\u060c;\u061b:|\-\u2013\u2014()[\]"'\u00ab\u00bb]+$/g;
/** The groups of a number run, split on spaces and dashes. */
const GROUP = /[^\s\u00a0\-\u2013\u2014]+/g;
/** Short groups (1-3 digits) at either end may be dropped: at most this many from each end. */
const MAX_DROPPED = 3;

type Reading = { start: number; end: number; check: MobileCheck; digits: number };

const digitCount = (s: string) => s.match(DIGITS)?.length ?? 0;

/**
 * The number in one run of digits. The whole run is tried first; when it isn't a number, short
 * groups (1-3 digits, set off by a space or a dash) are dropped from either end, keeping as many
 * groups as possible. A valid reading then still drops a short end group whenever the rest is
 * valid too and the group next to it has 4+ digits, so «+43 664 123456 2» is +43664123456,
 * never +436641234562; when that group is short too («+43 664 123 456 78»), the line is
 * refused as ambiguous. A leading group carrying the country code (`+…`, `00…`) is never dropped.
 */
function readRun(line: string, run: RegExpExecArray, intl: InternationalParser | null | undefined): Reading {
  const at = run.index;
  const groups = [...run[0].matchAll(GROUP)].map((g) => ({
    start: at + g.index,
    end: at + g.index + g[0].length,
    digits: digitCount(g[0]),
    code: /^\(?(?:\+|00)/.test(toWesternDigits(g[0])),
  }));
  const n = groups.length;
  const read = (i: number, j: number): Reading => ({
    start: groups[i].start,
    end: groups[j - 1].end,
    check: checkCampaignMobile(line.slice(groups[i].start, groups[j - 1].end), intl),
    digits: groups.slice(i, j).reduce((sum, g) => sum + g.digits, 0),
  });
  const short = (k: number) => groups[k].digits >= 1 && groups[k].digits <= 3;
  /** Whether groups [0, lead) and [n - trail, n) may be dropped. */
  const droppable = (lead: number, trail: number) => {
    if (lead > MAX_DROPPED || trail > MAX_DROPPED || lead + trail >= n) return false;
    for (let k = 0; k < lead; k++) if (!short(k) || groups[k].code) return false;
    for (let k = n - trail; k < n; k++) if (!short(k)) return false;
    return true;
  };

  const whole = read(0, n);
  let found: { lead: number; trail: number; reading: Reading } | null = null;
  for (let dropped = 0; dropped <= 2 * MAX_DROPPED && !found; dropped++) {
    for (let lead = 0; lead <= dropped && !found; lead++) {
      const trail = dropped - lead;
      if (!droppable(lead, trail)) continue;
      const reading = dropped === 0 ? whole : read(lead, n - trail);
      if (reading.check.ok) found = { lead, trail, reading };
    }
  }
  if (!found) return whole;
  // Shrink while a shorter reading is valid too: a short group set off next to a long one
  // (4+ digits) isn't part of the number. When the group next to it is short as well, both
  // readings may be real numbers, so the line is refused rather than guessed.
  for (;;) {
    const lead: number = found.lead;
    const trail: number = found.trail;
    const shorter: { l: number; t: number; neighbour: number }[] = [
      { l: lead, t: trail + 1, neighbour: n - trail - 2 },
      { l: lead + 1, t: trail, neighbour: lead + 1 },
    ];
    const valid = shorter.filter(({ l, t }) => droppable(l, t) && read(l, n - t).check.ok);
    if (valid.length === 0) return found.reading;
    if (valid.some(({ neighbour }) => groups[neighbour].digits < 4)) {
      return { ...found.reading, check: { ok: false, reason: "badInternational" } };
    }
    const { l, t } = valid[0];
    found = { lead: l, trail: t, reading: read(l, n - t) };
  }
}

/**
 * One typed line as its number and name. The number is the first run of digits that reads as
 * one (see `readRun`), else the longest run (for the reason). The name is the text next to it,
 * before it if that has a letter, else after it; a tab separates cells (a row pasted from Excel),
 * and the name is the nearest cell with a letter.
 */
function readTypedLine(
  line: string,
  intl: InternationalParser | null | undefined,
): { check: MobileCheck; name: string } | null {
  let chosen: Reading | null = null;
  let longest: Reading | null = null;
  for (const run of line.matchAll(NUMBER_RUN)) {
    const reading = readRun(line, run, intl);
    if (reading.check.ok) {
      chosen = reading;
      break;
    }
    if (!longest || reading.digits > longest.digits) longest = reading;
  }
  const pick = chosen ?? longest;
  if (!pick) return null;
  const cells = (part: string) =>
    part
      .split("\t")
      .map((c) => c.replace(NAME_EDGES, ""))
      .filter((c) => /\p{L}/u.test(c));
  const before = cells(line.slice(0, pick.start));
  const after = cells(line.slice(pick.end));
  return { check: pick.check, name: before.at(-1) ?? after[0] ?? "" };
}

function typedCandidates(
  text: string,
  intl: InternationalParser | null | undefined,
): { candidates: Candidate[]; cut: boolean } {
  const out: Candidate[] = [];
  let cut = false;
  text.split(/\r\n|\r|\n/).forEach((raw, i) => {
    const value = raw.trim();
    if (!value || cut) return;
    if (out.length >= MAX_TYPED_LINES) {
      cut = true;
      return;
    }
    const read = readTypedLine(value, intl);
    out.push({
      row: i + 1,
      value,
      typed: true,
      check: read ? read.check : { ok: false, reason: "notMobile" },
      name: read?.name ?? "",
    });
  });
  return { candidates: out, cut };
}

/** Keeps the first of each number, in order, and says why every other row was left out. */
function collect(candidates: Candidate[], typedCut = false): BuiltRecipients {
  const recipients: Recipient[] = [];
  const skipped: SkippedRow[] = [];
  const seen = new Set<string>();
  for (const c of candidates) {
    const skip = (reason: SkippedRow["reason"]) =>
      skipped.push(c.typed ? { row: c.row, value: c.value, reason, typed: true } : { row: c.row, value: c.value, reason });
    if (!c.check.ok) {
      skip(c.check.reason);
      continue;
    }
    if (seen.has(c.check.mobile)) {
      skip("duplicate");
      continue;
    }
    seen.add(c.check.mobile);
    recipients.push({ mobile: c.check.mobile, name: cutName(c.name) || null });
  }
  return { recipients, skipped, tooMany: recipients.length > MAX_RECIPIENTS, typedCut };
}

/** Cleans, de-duplicates and names a file's recipients. Row numbers are as Excel shows them (header = 1). */
export function buildRecipients(
  table: SheetTable,
  cols: { phone: number; name: number | null },
  intl?: InternationalParser | null,
): BuiltRecipients {
  return collect(fileCandidates(table, cols, intl));
}

/** The typed box's recipients: one a line, blank lines ignored; skipped lines carry their line number. */
export function parseTypedNumbers(text: string, intl?: InternationalParser | null): BuiltRecipients {
  const typed = typedCandidates(text, intl);
  return collect(typed.candidates, typed.cut);
}

/**
 * The file's recipients, then the typed ones. A number in both is kept once (the first one
 * wins), and the cap counts them together.
 */
export function combineRecipients(
  file: { table: SheetTable; cols: { phone: number; name: number | null } } | null,
  typed: string,
  intl?: InternationalParser | null,
): BuiltRecipients {
  const lines = typedCandidates(typed, intl);
  return collect([...(file ? fileCandidates(file.table, file.cols, intl) : []), ...lines.candidates], lines.cut);
}
