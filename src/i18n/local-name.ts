import type { Locale } from "./config";

/** The name to show: in English the trimmed `nameEn` when filled, otherwise `name`; Arabic always shows `name`. */
export function localName(row: { name: string; nameEn?: string | null }, locale: Locale): string {
  if (locale === "en") {
    const en = row.nameEn?.trim();
    if (en) return en;
  }
  return row.name;
}
