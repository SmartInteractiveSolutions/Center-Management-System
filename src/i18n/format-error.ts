import type { ErrorParam, ErrorPayload } from "@/lib/errors";
import type { Weekday } from "@/lib/schedule";
import type { ClientDictionary } from "./get-dictionary";
import type { Locale } from "./config";
import { formatTime, formatWeekday } from "./format";
import { interpolate } from "./interpolate";
import { localName } from "./local-name";

const FSI = "\u2068";
const PDI = "\u2069";

/** User-typed text isolated for direction, so an Arabic name in English text (or the reverse) can't reorder its neighbours. */
function isolate(text: string): string {
  return `${FSI}${text}${PDI}`;
}

function renderParam(p: ErrorParam, locale: Locale): string | number {
  if (typeof p === "number") return p;
  if (typeof p === "string") return isolate(p);
  if ("weekday" in p) return formatWeekday(p.weekday as Weekday, locale);
  if ("names" in p) return isolate(p.names.map((n) => localName(n, locale)).join(" "));
  return formatTime(p.time, locale);
}

/** An error code and its params as text in `locale`. Weekdays and times are formatted for the language, names are picked for it, and typed text is direction-isolated. */
export function formatError(
  t: ClientDictionary["errors"],
  locale: Locale,
  e: ErrorPayload,
): string {
  const vars: Record<string, string | number> = {};
  for (const [k, v] of Object.entries(e.params ?? {})) vars[k] = renderParam(v, locale);
  return interpolate(t[e.code], vars);
}
