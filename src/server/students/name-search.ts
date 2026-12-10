import { ilike, or, sql, type SQL } from "drizzle-orm";
import type { PgColumn } from "drizzle-orm/pg-core";
import { normalizeForSearch } from "@/components/shell/page-search";
import { toWesternDigits } from "@/lib/digits";
import { normalizeParentPhone } from "@/lib/parent-phone";

// Name and phone search for students and parents. The Arabic folding is `normalizeForSearch`'s,
// done on both sides: the query in JS, the column in SQL, so «اسماء» finds «أسماء» and
// «فاطمه» finds «فاطمة» (and the other way round) with no stored, folded copy of the name.

// Built from code points so no Arabic text lives outside the dictionaries.
const ch = (code: number) => String.fromCharCode(code);
/** Fathatan (U+064B) through sukun (U+0652), and tatweel (U+0640), as a regex class. */
const DIACRITICS_AND_TATWEEL = `[${ch(0x064b)}-${ch(0x0652)}${ch(0x0640)}]`;
/** Alif with hamza above, hamza below, madda; taa marbuta; alif maqsura … */
const FOLD_FROM = ch(0x0623) + ch(0x0625) + ch(0x0622) + ch(0x0629) + ch(0x0649);
/** … become bare alif (three times), haa and yaa, as in `normalizeForSearch`. */
const FOLD_TO = ch(0x0627) + ch(0x0627) + ch(0x0627) + ch(0x0647) + ch(0x064a);

export const escapeLike = (s: string) => s.replace(/[\\%_]/g, (c) => `\\${c}`);

/** `column` folded like `normalizeForSearch` (lowercase, no diacritics, hamza and taa marbuta folded). */
function foldedColumn(column: PgColumn): SQL {
  return sql`translate(regexp_replace(lower(${column}), ${DIACRITICS_AND_TATWEEL}, '', 'g'), ${FOLD_FROM}, ${FOLD_TO})`;
}

/** The folded `column` contains the folded query; null for a query that folds to nothing. */
export function nameMatches(column: PgColumn, q: string): SQL | null {
  const folded = normalizeForSearch(q);
  if (!folded) return null;
  return sql`${foldedColumn(column)} ilike ${`%${escapeLike(folded)}%`}`;
}

/**
 * The digits to look for in stored phones: a whole number in any accepted form (`+20 10…`,
 * Arabic digits, dashes) as stored, or at least 3 typed digits as a fragment. Null otherwise.
 */
export function phoneQuery(q: string): string | null {
  const full = normalizeParentPhone(q);
  if (full) return full.digits;
  const digits = toWesternDigits(q).replace(/[\s\-()+]/g, "");
  return /^\d{3,}$/.test(digits) ? digits : null;
}

/** Any of the phone columns contains the phone query's digits; null when the query isn't a phone. */
export function phoneMatches(columns: PgColumn[], q: string): SQL | null {
  const digits = phoneQuery(q);
  if (!digits) return null;
  return or(...columns.map((c) => ilike(c, `%${digits}%`)))!;
}
