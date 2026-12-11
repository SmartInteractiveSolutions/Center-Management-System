import { toWesternDigits } from "./digits";

/** An Egyptian mobile as `01XXXXXXXXX`, or null when it isn't one. */
export function normalizeEgyptianMobile(raw: string): string | null {
  let s = toWesternDigits(raw).replace(/[\s\-()]/g, "");
  if (s.startsWith("+20")) s = `0${s.slice(3)}`;
  else if (s.startsWith("0020")) s = `0${s.slice(4)}`;
  return /^01[0125]\d{8}$/.test(s) ? s : null;
}

/** Separators between the numbers in `centers.phones` (the Arabic marks as code points: no Arabic text outside the dictionaries). */
const BRANCH_PHONE_SEPARATORS = new RegExp(`[\\n\\r,;|${String.fromCharCode(0x060c, 0x061b)}]+|\\s-\\s`);

/**
 * The numbers in a branch's free-text `phones`, in order. Pieces are separated by a newline,
 * a comma, an Arabic comma, `;`, an Arabic semicolon, `|` or a spaced dash. A `/` after a
 * 2-3 digit area code starting with 0 joins (`03/5500161` is one number); any other `/`
 * separates (`01500808467 / 01208843338` is two). A number has 8-15 digits once non-digits
 * are removed; anything else is dropped. `text` is the trimmed piece as typed (to show);
 * `digits` is Western digits only (for `tel:` and for printing).
 */
export function splitBranchPhones(raw: string | null): { text: string; digits: string }[] {
  if (!raw) return [];
  const out: { text: string; digits: string }[] = [];
  const add = (text: string) => {
    const digits = toWesternDigits(text).replace(/\D/g, "");
    if (digits.length >= 8 && digits.length <= 15) out.push({ text, digits });
  };
  for (const piece of raw.split(BRANCH_PHONE_SEPARATORS)) {
    const parts = piece.split("/").map((p) => p.trim());
    for (let i = 0; i < parts.length; i++) {
      let text = parts[i];
      while (i + 1 < parts.length && /^0\d{1,2}$/.test(toWesternDigits(text))) {
        text = `${text}/${parts[++i]}`;
      }
      if (text) add(text);
    }
  }
  return out;
}
