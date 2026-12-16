import { localizePath, type Locale } from "@/i18n/config";
import { formatDate, formatTime } from "@/i18n/format";
import type { ClientDictionary } from "@/i18n/get-dictionary";
import { interpolate } from "@/i18n/interpolate";
import type { ChargeLabel } from "@/server/payments/ledger";
import type { RequirementRow } from "@/server/payments/requirements";

// How a fee is named on the money screens and the receipt (spec 2026-12-14-payments-design
// §5.5): a monthly fee by its month and group («ديسمبر 2026 · …»), a one-off by its title.

const MONTH_LOCALE: Record<Locale, string> = { ar: "ar-EG-u-nu-latn", en: "en-GB" };
const monthFormats = new Map<Locale, Intl.DateTimeFormat>();

/** `YYYY-MM` as the month's name and year, from `Intl`: `ديسمبر 2026` / `December 2026`. */
export function monthName(period: string, locale: Locale): string {
  let f = monthFormats.get(locale);
  if (!f) {
    f = new Intl.DateTimeFormat(MONTH_LOCALE[locale], { month: "long", year: "numeric", timeZone: "UTC" });
    monthFormats.set(locale, f);
  }
  const [y, m] = period.split("-").map(Number);
  return f.format(new Date(Date.UTC(y, m - 1, 1)));
}

/** A charge's name: its title (one-off), else its month and group (monthly). */
export function chargeLabelText(label: ChargeLabel, locale: Locale): string {
  if (label.title !== null) return label.title;
  if (label.period === null) return label.groupName ?? "";
  const month = monthName(label.period, locale);
  return label.groupName ? `${month} · ${label.groupName}` : month;
}

const CLOCK = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Africa/Cairo",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

/** An ISO timestamp as its Cairo date and 12-hour time: `14 ديسمبر 2026` and `4:05 م`. */
export function cairoDateTime(iso: string, locale: Locale): { date: string; time: string } {
  const d = new Date(iso);
  return { date: formatDate(d, locale), time: formatTime(CLOCK.format(d), locale) };
}

/** The receipt's print address, which opens the print dialog by itself. */
export function receiptHref(locale: Locale, paymentId: string): string {
  return localizePath(locale, `/receipt/${paymentId}?print=1`);
}

/** Who a one-off charge is for: «مجموعة …», «مستوى …» or how many chosen students. */
export function requirementTargetText(
  t: ClientDictionary["payments"]["requirements"],
  r: Pick<RequirementRow, "target" | "targetLabel">,
): string {
  return interpolate(t.target[r.target], { name: r.targetLabel });
}

/** Piasters as the text of an amount field: `60`, `120.50`. */
export function amountInput(p: number): string {
  const pounds = String(Math.floor(p / 100));
  return p % 100 === 0 ? pounds : `${pounds}.${String(p % 100).padStart(2, "0")}`;
}

/** A `YYYY-MM-DD` due date as a Cairo date. */
export function dueDateText(date: string, locale: Locale): string {
  return formatDate(new Date(`${date}T12:00:00Z`), locale);
}
