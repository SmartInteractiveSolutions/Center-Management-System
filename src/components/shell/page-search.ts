import type { NavKey } from "./nav";

/** One page the search can jump to: a sidebar item with its label in the page's language. */
export interface PageEntry {
  key: NavKey;
  label: string;
  /** Path without the locale, e.g. `/admin/rooms`. */
  href: string;
  soon: boolean;
}

// Built from code points so no Arabic text lives outside the dictionaries.
const ch = (code: number) => String.fromCharCode(code);
/** Fathatan (U+064B) through sukun (U+0652), and tatweel (U+0640). */
const DIACRITICS_AND_TATWEEL = new RegExp(`[${ch(0x064b)}-${ch(0x0652)}${ch(0x0640)}]`, "g");
/** Alif with hamza above (U+0623), hamza below (U+0625) or madda (U+0622). */
const ALIF_VARIANTS = new RegExp(`[${ch(0x0623)}${ch(0x0625)}${ch(0x0622)}]`, "g");
const ALIF = ch(0x0627);
const TAA_MARBUTA = new RegExp(ch(0x0629), "g");
const HAA = ch(0x0647);
const ALIF_MAQSURA = new RegExp(ch(0x0649), "g");
const YAA = ch(0x064a);

/**
 * Folds text the way people type it: lowercase, no Arabic diacritics or tatweel, every
 * alif with a hamza or madda as a bare alif, taa marbuta as haa, alif maqsura as yaa,
 * trimmed. So a query typed without the hamza still finds a label written with it.
 */
export function normalizeForSearch(s: string): string {
  return s
    .toLowerCase()
    .replace(DIACRITICS_AND_TATWEEL, "")
    .replace(ALIF_VARIANTS, ALIF)
    .replace(TAA_MARBUTA, HAA)
    .replace(ALIF_MAQSURA, YAA)
    .trim();
}

/**
 * The entries whose normalized label contains the normalized query, in input order.
 * An empty query returns them all. Extra fields on the entries are kept.
 */
export function searchPages<T extends PageEntry>(entries: readonly T[], query: string): T[] {
  const q = normalizeForSearch(query);
  if (q === "") return [...entries];
  return entries.filter((e) => normalizeForSearch(e.label).includes(q));
}
