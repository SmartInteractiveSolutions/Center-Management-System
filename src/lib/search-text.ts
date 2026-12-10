// How typed search text is folded, shared by the page search (client) and the name search
// (server, src/server/students/name-search.ts, which applies the same fold in SQL).

// Built from code points so no Arabic text lives outside the dictionaries.
const ch = (code: number) => String.fromCharCode(code);

/** Fathatan (U+064B) through sukun (U+0652), and tatweel (U+0640), as a regex character class. */
export const DIACRITICS_AND_TATWEEL_CLASS = `[${ch(0x064b)}-${ch(0x0652)}${ch(0x0640)}]`;

/**
 * Single-character folds, as parallel strings (the shape of SQL `translate`): alif with hamza
 * above (U+0623), hamza below (U+0625) or madda (U+0622) to bare alif; taa marbuta to haa;
 * alif maqsura to yaa.
 */
export const FOLD_FROM = ch(0x0623) + ch(0x0625) + ch(0x0622) + ch(0x0629) + ch(0x0649);
export const FOLD_TO = ch(0x0627) + ch(0x0627) + ch(0x0627) + ch(0x0647) + ch(0x064a);

const DIACRITICS_AND_TATWEEL = new RegExp(DIACRITICS_AND_TATWEEL_CLASS, "g");
const FOLDABLE = new RegExp(`[${FOLD_FROM}]`, "g");

/**
 * Folds text the way people type it: lowercase, no Arabic diacritics or tatweel, every
 * alif with a hamza or madda as a bare alif, taa marbuta as haa, alif maqsura as yaa,
 * trimmed. So a query typed without the hamza still finds a label written with it.
 */
export function normalizeForSearch(s: string): string {
  return s
    .toLowerCase()
    .replace(DIACRITICS_AND_TATWEEL, "")
    .replace(FOLDABLE, (c) => FOLD_TO[FOLD_FROM.indexOf(c)])
    .trim();
}
