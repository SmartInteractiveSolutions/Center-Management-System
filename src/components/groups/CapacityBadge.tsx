import { TriangleAlertIcon } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import type { Locale } from "@/i18n/config";
import { formatNumber } from "@/i18n/format";
import type { ClientDictionary } from "@/i18n/get-dictionary";
import { interpolate } from "@/i18n/interpolate";

/**
 * How full a group's room is, as «12/30». Above capacity it is a warning («32/30»):
 * enrolling still works (spec §6). No hooks, so server and client components both use it.
 */
export function CapacityBadge({
  enrolled,
  capacity,
  locale,
  t,
}: {
  enrolled: number;
  capacity: number;
  locale: Locale;
  t: Pick<ClientDictionary["groups"], "occupancy" | "overCapacity">;
}) {
  const over = enrolled > capacity;
  const label = interpolate(t.occupancy, {
    enrolled: formatNumber(enrolled, locale),
    capacity: formatNumber(capacity, locale),
  });
  const full = over ? `${label}. ${t.overCapacity}` : label;
  return (
    <Badge variant={over ? "destructive" : "secondary"} data-over={over} title={full}>
      {over && <TriangleAlertIcon aria-hidden />}
      <span aria-hidden dir="ltr">{`${formatNumber(enrolled, locale)}/${formatNumber(capacity, locale)}`}</span>
      <span className="sr-only">{full}</span>
    </Badge>
  );
}
