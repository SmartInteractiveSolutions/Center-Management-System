import { formatMoney } from "@/i18n/format";
import type { Locale } from "@/i18n/config";
import { toWesternDigits } from "./digits";

/** Pounds typed by a person ("60", "60.5") to integer piasters, with no float arithmetic. */
export function parseMoneyToPiasters(raw: string): number | null {
  const s = toWesternDigits(raw).trim();
  const m = /^(\d{1,7})(?:\.(\d{1,2}))?$/.exec(s);
  if (!m) return null;
  return Number(m[1]) * 100 + Number((m[2] ?? "").padEnd(2, "0"));
}

/** Piasters as money: no decimals for whole pounds, otherwise exactly two. */
export function formatMoneyPiasters(p: number, l: Locale): string {
  return formatMoney(p / 100, l, p % 100 === 0 ? 0 : 2);
}
