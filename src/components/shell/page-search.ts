import { normalizeForSearch } from "@/lib/search-text";
import type { NavKey } from "./nav";

/** Moved to `@/lib/search-text` (the server shares it); re-exported for existing imports. */
export { normalizeForSearch };

/** One page the search can jump to: a sidebar item with its label in the page's language. */
export interface PageEntry {
  key: NavKey;
  label: string;
  /** Path without the locale, e.g. `/admin/rooms`. */
  href: string;
  soon: boolean;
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
