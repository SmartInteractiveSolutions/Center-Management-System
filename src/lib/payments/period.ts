// A fee period is a Cairo calendar month written `YYYY-MM`. Everything here is plain string and
// integer math on calendar dates, so no time zone is involved.

const PERIOD = /^[0-9]{4}-(0[1-9]|1[0-2])$/;

export function isPeriod(s: string): boolean {
  return PERIOD.test(s);
}

function parts(period: string): { year: number; month: number } {
  if (!isPeriod(period)) throw new Error(`not a period: ${period}`);
  return { year: Number(period.slice(0, 4)), month: Number(period.slice(5, 7)) };
}

const pad = (n: number, width: number) => String(n).padStart(width, "0");

/** The period a `YYYY-MM-DD` date falls in. */
export function periodOf(date: string): string {
  return date.slice(0, 7);
}

/** First and last day of the month. */
export function periodBounds(period: string): { first: string; last: string } {
  const { year, month } = parts(period);
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return { first: `${period}-01`, last: `${period}-${pad(lastDay, 2)}` };
}

/** A monthly fee is due on the 1st of its period. */
export function periodDueDate(period: string): string {
  return periodBounds(period).first;
}

/** The period `n` months after (or before, when negative) `period`. */
export function addPeriods(period: string, n: number): string {
  const { year, month } = parts(period);
  const index = year * 12 + (month - 1) + n;
  return `${pad(Math.floor(index / 12), 4)}-${pad((index % 12) + 1, 2)}`;
}
