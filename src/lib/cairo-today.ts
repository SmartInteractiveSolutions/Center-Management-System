const WEEKDAY_INDEX: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };

/** Weekday (JS numbering) and `YYYY-MM` of `now` in Cairo. These are data, not display strings. */
export function cairoToday(now: Date): { weekday: number; month: string } {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "Africa/Cairo",
    weekday: "short",
    year: "numeric",
    month: "2-digit",
  }).formatToParts(now);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  return { weekday: WEEKDAY_INDEX[get("weekday")], month: `${get("year")}-${get("month")}` };
}

/** `now` as a `YYYY-MM-DD` date in Cairo, the form of a Postgres `date` column. */
export function cairoDate(now: Date): string {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "Africa/Cairo",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(now);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  return `${get("year")}-${get("month")}-${get("day")}`;
}

/** The calendar day `n` days after (or before, when negative) `YYYY-MM-DD`. */
export function addDays(date: string, n: number): string {
  const [y, m, d] = date.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}

/** The calendar day after `YYYY-MM-DD`. */
export const nextDate = (date: string): string => addDays(date, 1);

const WALL_CLOCK = new Intl.DateTimeFormat("en-US", {
  timeZone: "Africa/Cairo",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hourCycle: "h23",
});

/** The minute of the day in Cairo: 0 at midnight, 1439 at 23:59. */
export function cairoMinute(at: Date): number {
  const parts = WALL_CLOCK.formatToParts(at);
  const get = (t: string) => Number(parts.find((p) => p.type === t)?.value ?? 0);
  return get("hour") * 60 + get("minute");
}

/** How far Cairo's clock is ahead of UTC at `at`, in milliseconds (2 or 3 hours). */
function cairoOffsetMs(at: Date): number {
  const parts = WALL_CLOCK.formatToParts(at);
  const get = (t: string) => Number(parts.find((p) => p.type === t)?.value ?? 0);
  const wall = Date.UTC(get("year"), get("month") - 1, get("day"), get("hour"), get("minute"), get("second"));
  return wall - (at.getTime() - at.getUTCMilliseconds());
}

/**
 * The instant a Cairo day (`YYYY-MM-DD`) starts. Summer time is honoured: the offset is read at
 * the start itself, so a day that begins at 01:00 (the switch happens at midnight) starts then.
 */
export function cairoDayStart(date: string): Date {
  const [y, m, d] = date.split("-").map(Number);
  const wall = Date.UTC(y, m - 1, d);
  let t = wall - cairoOffsetMs(new Date(wall));
  t = wall - cairoOffsetMs(new Date(t));
  return new Date(t);
}
