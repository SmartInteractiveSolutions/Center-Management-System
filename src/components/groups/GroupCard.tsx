import Link from "next/link";
import { Badge } from "@/components/ui/badge";
import type { Locale } from "@/i18n/config";
import { localizePath } from "@/i18n/config";
import { formatNumber, formatTime, formatWeekdays } from "@/i18n/format";
import type { ClientDictionary } from "@/i18n/get-dictionary";
import { interpolate } from "@/i18n/interpolate";
import { localName } from "@/i18n/local-name";
import { formatMoneyPiasters } from "@/lib/money";
import type { GroupRow } from "@/server/setup/groups";
import type { Occupancy } from "@/server/students/enrollments";
import { CapacityBadge } from "./CapacityBadge";

/**
 * One group in the list: subject as the title, then level, teacher, room (with how full it
 * is, «32/30» as a warning), days, time and fee.
 */
export function GroupCard({
  group,
  locale,
  t,
  showBranch,
  occupancy,
}: {
  group: GroupRow;
  locale: Locale;
  t: ClientDictionary["groups"];
  showBranch: boolean;
  occupancy?: Occupancy;
}) {
  const title = localName(group.subject, locale);
  return (
    <li className="rounded-xl bg-card ring-1 ring-foreground/10 transition-colors focus-within:ring-ring/60 hover:bg-muted/40">
      <Link
        href={localizePath(locale, `/admin/groups/${group.id}`)}
        className="flex flex-col gap-3 rounded-xl p-4 outline-none"
      >
        <div className="flex flex-wrap items-center gap-1.5">
          <h2 className="me-auto text-lg font-bold">
            <bdi>{title}</bdi>
          </h2>
          {showBranch && (
            <Badge variant="outline">
              <bdi>{localName({ name: group.centerName, nameEn: group.centerNameEn }, locale)}</bdi>
            </Badge>
          )}
          {!group.active && <Badge variant="secondary">{t.inactive}</Badge>}
          {group.showOnWebsite && <Badge variant="secondary">{t.onWebsite}</Badge>}
        </div>
        <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-sm">
          <dt className="text-muted-foreground">{t.level}</dt>
          <dd>
            <bdi>{localName(group.level, locale)}</bdi>
          </dd>
          <dt className="text-muted-foreground">{t.teacher}</dt>
          <dd>
            <bdi>{localName(group.teacher, locale)}</bdi>
          </dd>
          <dt className="text-muted-foreground">{t.room}</dt>
          <dd className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <span>
              <bdi>{group.room.name}</bdi> ·{" "}
              {interpolate(t.capacityValue, { count: formatNumber(group.room.capacity, locale) })}
            </span>
            {occupancy && (
              <CapacityBadge enrolled={occupancy.enrolled} capacity={occupancy.capacity} locale={locale} t={t} />
            )}
          </dd>
          <dt className="text-muted-foreground">{t.days}</dt>
          <dd>{formatWeekdays(group.weekdays, locale)}</dd>
        </dl>
        <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
          <span>
            {formatTime(group.startTime, locale)} – {formatTime(group.endTime, locale)}
          </span>
          <span className="font-bold">{formatMoneyPiasters(group.monthlyFee, locale)}</span>
        </div>
      </Link>
    </li>
  );
}
