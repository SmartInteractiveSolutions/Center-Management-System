import type { Locale } from "./config";
import { WEEK_ORDER, type Weekday } from "@/lib/schedule";

const NUMBER_LOCALE: Record<Locale, string> = { ar: "ar-EG-u-nu-latn", en: "en-GB" };
const DATE_LOCALE: Record<Locale, string> = { ar: "ar-EG-u-nu-latn", en: "en-GB" };

export function formatNumber(n: number, l: Locale, fractionDigits?: number): string {
  const opts = fractionDigits === undefined ? undefined : { minimumFractionDigits: fractionDigits, maximumFractionDigits: fractionDigits };
  return new Intl.NumberFormat(NUMBER_LOCALE[l], opts).format(n);
}

export function formatDate(d: Date, l: Locale): string {
  return new Intl.DateTimeFormat(DATE_LOCALE[l], {
    day: "numeric",
    month: l === "ar" ? "long" : "short",
    year: "numeric",
    timeZone: "Africa/Cairo",
  }).format(d);
}

export function formatMoney(amount: number, l: Locale, fractionDigits?: number): string {
  return l === "ar"
    ? `${formatNumber(amount, "ar", fractionDigits)} ج.م`
    : `EGP ${formatNumber(amount, "en", fractionDigits)}`;
}

// Fixed tables (never Intl) so weekday, month and time wording is stable across ICU versions.
const WEEKDAY_NAMES: Record<Locale, readonly string[]> = {
  ar: ["الأحد", "الاثنين", "الثلاثاء", "الأربعاء", "الخميس", "الجمعة", "السبت"],
  en: ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"],
};
const MONTH_NAMES: Record<Locale, readonly string[]> = {
  ar: ["يناير", "فبراير", "مارس", "أبريل", "مايو", "يونيو", "يوليو", "أغسطس", "سبتمبر", "أكتوبر", "نوفمبر", "ديسمبر"],
  en: ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"],
};
const MERIDIEM: Record<Locale, { am: string; pm: string }> = {
  ar: { am: "ص", pm: "م" },
  en: { am: "am", pm: "pm" },
};
const LIST_SEPARATOR: Record<Locale, string> = { ar: "، ", en: ", " };

export function formatWeekday(d: Weekday, l: Locale): string {
  return WEEKDAY_NAMES[l][d];
}

/** Items joined with the language's list separator: `أ، ب` / `a, b`. */
export function formatList(items: string[], l: Locale): string {
  return items.join(LIST_SEPARATOR[l]);
}

/** Weekdays in Egyptian week order (Saturday first), joined for the language. */
export function formatWeekdays(days: number[], l: Locale): string {
  return formatList(
    WEEK_ORDER.filter((d) => days.includes(d)).map((d) => formatWeekday(d, l)),
    l,
  );
}

/** `HH:MM` or `HH:MM:SS` (24-hour) as 12-hour time: `4:30 م` / `4:30 pm`. */
export function formatTime(hhmm: string, l: Locale): string {
  const [h, m] = hhmm.split(":");
  const hour = Number(h);
  const word = hour < 12 ? MERIDIEM[l].am : MERIDIEM[l].pm;
  return `${hour % 12 === 0 ? 12 : hour % 12}:${m} ${word}`;
}

/** A minute of the day (0 to 1439) as 12-hour time: `9:00 am`. */
export function formatMinute(minute: number, l: Locale): string {
  return formatTime(`${Math.floor(minute / 60)}:${String(minute % 60).padStart(2, "0")}`, l);
}

/** `YYYY-MM` as `يوليو 2026` / `July 2026`. */
export function formatMonth(yyyymm: string, l: Locale): string {
  const [y, m] = yyyymm.split("-");
  return `${MONTH_NAMES[l][Number(m) - 1]} ${y}`;
}
