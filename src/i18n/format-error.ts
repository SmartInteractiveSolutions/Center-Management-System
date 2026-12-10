import type { ErrorParam, ErrorPayload } from "@/lib/errors";
import type { Weekday } from "@/lib/schedule";
import type { ClientDictionary } from "./get-dictionary";
import type { Locale } from "./config";
import { formatList, formatTime, formatWeekday } from "./format";
import { interpolate, isolate } from "./interpolate";
import { localName } from "./local-name";

function renderParam(p: ErrorParam, locale: Locale): string | number {
  if (typeof p === "number") return p;
  if (typeof p === "string") return isolate(p);
  if ("weekday" in p) return formatWeekday(p.weekday as Weekday, locale);
  if ("names" in p) return isolate(p.names.map((n) => localName(n, locale)).join(" "));
  if ("list" in p) return formatList(p.list.map(isolate), locale);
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
