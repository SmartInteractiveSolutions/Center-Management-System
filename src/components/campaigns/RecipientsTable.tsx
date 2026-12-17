import { Download } from "lucide-react";
import Link from "next/link";
import { Badge } from "@/components/ui/badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { localizePath, type Locale } from "@/i18n/config";
import { formatDate, formatNumber } from "@/i18n/format";
import type { ClientDictionary } from "@/i18n/get-dictionary";
import { interpolate } from "@/i18n/interpolate";
import { SHOWN_STATUSES, type ShownStatus } from "@/lib/campaigns/shown-status";
import type { CampaignRecipientRow, RecipientCounts } from "@/server/campaigns/campaigns";

const STATUS_VARIANT = {
  pending: "outline",
  sending: "secondary",
  queued: "secondary",
  sent: "default",
  unconfirmed: "outline",
  failed: "destructive",
  skipped: "secondary",
} as const satisfies Record<ShownStatus, "default" | "secondary" | "outline" | "destructive">;

/**
 * A campaign's numbers, 100 a page, filterable by status with plain links (the page reads
 * `?status=` and `?page=`). Failed and unconfirmed numbers show why. Renders on the server.
 */
export function RecipientsTable({
  campaignId,
  rows,
  counts,
  total,
  filter,
  page,
  pageCount,
  locale,
  t,
}: {
  campaignId: string;
  rows: CampaignRecipientRow[];
  counts: RecipientCounts;
  total: number;
  filter: ShownStatus | null;
  page: number;
  pageCount: number;
  locale: Locale;
  t: ClientDictionary["campaigns"];
}) {
  const href = (status: ShownStatus | null, p = 1) => {
    const q = new URLSearchParams();
    if (status) q.set("status", status);
    if (p > 1) q.set("page", String(p));
    const qs = q.toString();
    return localizePath(locale, `/admin/campaigns/${campaignId}${qs ? `?${qs}` : ""}`);
  };
  const chip = (status: ShownStatus | null, label: string, n: number) => {
    const current = status === filter;
    return (
      <Link
        key={status ?? "all"}
        href={href(status)}
        aria-current={current ? "page" : undefined}
        className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-sm ring-1 ring-foreground/10 ${current ? "bg-primary text-primary-foreground" : "hover:bg-muted"}`}
      >
        {label}
        <span className="tabular-nums opacity-80">{formatNumber(n, locale)}</span>
      </Link>
    );
  };

  return (
    <section aria-labelledby="campaign-recipients-heading" className="flex flex-col gap-3">
      <h2 id="campaign-recipients-heading" className="text-lg font-bold">
        {t.recipientsTitle}
      </h2>
      <nav aria-label={t.filterLabel} className="flex flex-wrap gap-2">
        {chip(null, t.filterAll, total)}
        {SHOWN_STATUSES.map((s) => chip(s, t.recipientStatus[s], counts[s]))}
      </nav>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        {/* A plain link: the browser saves the file the route sends. */}
        <a
          href={`/api/campaigns/results?${new URLSearchParams({ id: campaignId, ...(filter ? { status: filter } : {}) })}`}
          download
          className="inline-flex w-fit items-center gap-1.5 rounded-md px-3 py-1.5 text-sm font-medium ring-1 ring-foreground/15 hover:bg-muted"
        >
          <Download aria-hidden className="size-4" />
          {t.results.download}
        </a>
        <p className="text-xs text-muted-foreground">{t.results.hint}</p>
      </div>

      {rows.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t.noRecipients}</p>
      ) : (
        <div className="overflow-x-auto rounded-xl ring-1 ring-foreground/10">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t.colMobile}</TableHead>
                <TableHead>{t.colName}</TableHead>
                <TableHead>{t.colStatus}</TableHead>
                <TableHead>{t.colError}</TableHead>
                <TableHead>{t.colSentAt}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((r) => (
                <TableRow key={r.id}>
                  <TableCell>
                    <bdi dir="ltr">{r.mobile}</bdi>
                  </TableCell>
                  <TableCell>{r.name ? <bdi>{r.name}</bdi> : null}</TableCell>
                  <TableCell>
                    <Badge variant={STATUS_VARIANT[r.status]}>{t.recipientStatus[r.status]}</Badge>
                  </TableCell>
                  <TableCell className="max-w-72 whitespace-normal text-sm text-muted-foreground">
                    {(r.status === "failed" || r.status === "unconfirmed" || r.status === "queued") && r.error ? <bdi>{r.error}</bdi> : null}
                  </TableCell>
                  <TableCell className="text-sm text-muted-foreground">
                    {r.sentAt ? formatDate(r.sentAt, locale) : null}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}

      {pageCount > 1 && (
        <div className="flex flex-wrap items-center gap-3 text-sm">
          {page > 1 && (
            <Link href={href(filter, page - 1)} className="underline underline-offset-4">
              {t.prev}
            </Link>
          )}
          <span className="text-muted-foreground">
            {interpolate(t.pageOf, { page: formatNumber(page, locale), pages: formatNumber(pageCount, locale) })}
          </span>
          {page < pageCount && (
            <Link href={href(filter, page + 1)} className="underline underline-offset-4">
              {t.next}
            </Link>
          )}
        </div>
      )}
    </section>
  );
}
