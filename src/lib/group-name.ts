import type { Locale } from "@/i18n/config";
import { formatTime, formatWeekdays } from "@/i18n/format";
import { localName } from "@/i18n/local-name";

type Named = { name: string; nameEn?: string | null };

/** `Level – Subject – time – days – Teacher`, with the parts in the viewer's language. */
export function groupDisplayName(
  p: { level: Named; subject: Named; teacher: Named; startTime: string; weekdays: number[] },
  l: Locale,
): string {
  return [
    localName(p.level, l),
    localName(p.subject, l),
    formatTime(p.startTime, l),
    formatWeekdays(p.weekdays, l),
    localName(p.teacher, l),
  ].join(" – ");
}
