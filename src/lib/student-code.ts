import { toWesternDigits } from "./digits";

export const CODE_DIGITS = 6;
export const MAX_CODE_NUMBER = 999_999;

// Built from code points so no Arabic text lives outside the dictionaries.
const ch = (code: number) => String.fromCharCode(code);

/** Arabic (101) layout: the character each Latin key types, mapped back to that key. */
const ARABIC_LAYOUT: Record<string, string> = {
  [ch(0x0636)]: "Q",
  [ch(0x0635)]: "W",
  [ch(0x062b)]: "E",
  [ch(0x0642)]: "R",
  [ch(0x0641)]: "T",
  [ch(0x063a)]: "Y",
  [ch(0x0639)]: "U",
  [ch(0x0647)]: "I",
  [ch(0x062e)]: "O",
  [ch(0x062d)]: "P",
  [ch(0x0634)]: "A",
  [ch(0x0633)]: "S",
  [ch(0x064a)]: "D",
  [ch(0x0628)]: "F",
  [ch(0x0644)]: "G",
  [ch(0x0627)]: "H",
  [ch(0x062a)]: "J",
  [ch(0x0646)]: "K",
  [ch(0x0645)]: "L",
  [ch(0x0626)]: "Z",
  [ch(0x0621)]: "X",
  [ch(0x0624)]: "C",
  [ch(0x0631)]: "V",
  [ch(0x0649)]: "N",
  [ch(0x0629)]: "M",
};
/** The B key types two characters, lam + alef, so it is replaced before the single-letter map. */
const LAM_ALEF = new RegExp(ch(0x0644) + ch(0x0627), "g");

/** `M-000123`: 1-3 capital letters, a hyphen, six digits. */
export function formatStudentCode(prefix: string, n: number): string {
  return `${prefix}-${String(n).padStart(CODE_DIGITS, "0")}`;
}

/**
 * Reads what a barcode scanner typed: any case, hyphen optional, Arabic digits, whitespace,
 * and letters typed on an Arabic keyboard layout. Null for anything else, or number 0 / > 999999.
 */
export function parseScannedCode(raw: string): { prefix: string; number: number } | null {
  const s = toWesternDigits(raw)
    .trim()
    .replace(LAM_ALEF, "B")
    .replace(/[\u0600-\u06FF]/g, (c) => ARABIC_LAYOUT[c] ?? c);
  // ASCII letters only, checked before upper-casing so ß can't fold into SS.
  const m = /^([A-Za-z]{1,3})-?(\d{6})$/.exec(s);
  if (!m) return null;
  const number = Number(m[2]);
  if (number < 1 || number > MAX_CODE_NUMBER) return null;
  return { prefix: m[1].toUpperCase(), number };
}

/** `m000123` */
export function studentUsername(prefix: string, n: number): string {
  return `${prefix.toLowerCase()}${String(n).padStart(CODE_DIGITS, "0")}`;
}

/** `m01012345678` */
export function parentUsername(prefix: string, phoneDigits: string): string {
  return `${prefix.toLowerCase()}${phoneDigits}`;
}

/** Attempt 1 is the base; attempt n (2-9) is `base_n`. */
export function withUsernameSuffix(base: string, attempt: number): string {
  if (!Number.isInteger(attempt) || attempt < 1 || attempt > 9) {
    throw new RangeError("attempt must be 1-9");
  }
  return attempt === 1 ? base : `${base}_${attempt}`;
}
