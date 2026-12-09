import { toWesternDigits } from "./digits";

/** An Egyptian mobile as `01XXXXXXXXX`, or null when it isn't one. */
export function normalizeEgyptianMobile(raw: string): string | null {
  let s = toWesternDigits(raw).replace(/[\s\-()]/g, "");
  if (s.startsWith("+20")) s = `0${s.slice(3)}`;
  else if (s.startsWith("0020")) s = `0${s.slice(4)}`;
  return /^01[0125]\d{8}$/.test(s) ? s : null;
}
