import Link from "next/link";
import { localizePath, type Locale } from "@/i18n/config";
import { formatDate, formatNumber } from "@/i18n/format";
import type { ClientDictionary } from "@/i18n/get-dictionary";
import { interpolate } from "@/i18n/interpolate";
import { localName } from "@/i18n/local-name";
import type { CampaignSummary } from "@/server/campaigns/campaigns";
import { CampaignStatusBadge } from "./CampaignStatusBadge";

/**
 * The «الحملات» list: name, state, «اتبعت ٣٢٠ من ٨٥٠», failures and when it was made, newest
 * first. Renders on the server.
 */
export function CampaignsList({
  rows,
  locale,
  t,
  showBranch,
}: {
  rows: CampaignSummary[];
  locale: Locale;
  t: ClientDictionary["campaigns"];
  showBranch: boolean;
}) {
  if (rows.length === 0) return <p className="text-sm text-muted-foreground">{t.empty}</p>;
  return (
    <ul className="grid gap-3">
      {rows.map((c) => (
        <li key={c.id}>
          <Link
            href={localizePath(locale, `/admin/campaigns/${c.id}`)}
            className="flex flex-col gap-2 rounded-xl bg-card p-4 ring-1 ring-foreground/10 transition-colors hover:bg-muted/50 focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
          >
            <span className="flex flex-wrap items-center gap-2">
              <span className="me-auto font-bold">
                <bdi>{c.name}</bdi>
              </span>
              <CampaignStatusBadge status={c.status} label={t.status[c.status]} />
            </span>
            <span className="flex flex-wrap gap-x-4 gap-y-1 text-sm text-muted-foreground">
              <span>
                {interpolate(t.progress, { sent: formatNumber(c.counts.sent, locale), total: formatNumber(c.total, locale) })}
              </span>
              {c.counts.unconfirmed > 0 && (
                <span>{interpolate(t.unconfirmedCount, { count: formatNumber(c.counts.unconfirmed, locale) })}</span>
              )}
              {c.counts.failed > 0 && (
                <span className="text-destructive">
                  {interpolate(t.failedCount, { count: formatNumber(c.counts.failed, locale) })}
                </span>
              )}
              <span>{interpolate(t.createdOn, { date: formatDate(c.createdAt, locale) })}</span>
              {showBranch && (
                <span>
                  {t.branch}: <bdi>{localName({ name: c.centerName, nameEn: c.centerNameEn }, locale)}</bdi>
                </span>
              )}
            </span>
          </Link>
        </li>
      ))}
    </ul>
  );
}
