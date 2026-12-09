import { toWesternDigits } from "./digits";

/** JS `getDay()` numbering: 0 = Sunday … 6 = Saturday. */
export type Weekday = 0 | 1 | 2 | 3 | 4 | 5 | 6;

/** Egyptian week order, starting on Saturday. */
export const WEEK_ORDER: readonly Weekday[] = [6, 0, 1, 2, 3, 4, 5];

export type Slot = { weekdays: number[]; start: string; end: string };
export type Pause = { fromMonth: string; toMonth: string };

/** `H:MM` or `HH:MM` (24-hour, digits of any script) to `HH:MM`, or null. */
export function parseTime(raw: string): string | null {
  const m = /^(\d{1,2}):(\d{2})$/.exec(toWesternDigits(raw).trim());
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (h > 23 || min > 59) return null;
  return `${String(h).padStart(2, "0")}:${m[2]}`;
}

/** Minutes since midnight of `HH:MM` (seconds, if any, are ignored). */
export function toMinutes(hhmm: string): number {
  const [h, m] = hhmm.split(":");
  return Number(h) * 60 + Number(m);
}

/** Two slots collide when they share a weekday and their times overlap; touching times don't. */
export function slotsOverlap(a: Slot, b: Slot): boolean {
  if (!a.weekdays.some((d) => b.weekdays.includes(d))) return false;
  return toMinutes(a.start) < toMinutes(b.end) && toMinutes(b.start) < toMinutes(a.end);
}

export function isMonth(s: string): boolean {
  return /^\d{4}-(0[1-9]|1[0-2])$/.test(s);
}

/** Inclusive `YYYY-MM` range check (the strings compare in calendar order). */
export function isPausedIn(pauses: Pause[], month: string): boolean {
  return pauses.some((p) => p.fromMonth <= month && month <= p.toMonth);
}

export function monthRangesOverlap(a: Pause, b: Pause): boolean {
  return a.fromMonth <= b.toMonth && b.fromMonth <= a.toMonth;
}
