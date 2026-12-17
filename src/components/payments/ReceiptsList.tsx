"use client";

import Link from "next/link";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { localizePath } from "@/i18n/config";
import { formatNumber } from "@/i18n/format";
import { useI18n } from "@/i18n/I18nProvider";
import { interpolate } from "@/i18n/interpolate";
import { localName } from "@/i18n/local-name";
import { formatMoneyPiasters } from "@/lib/money";
import type { ReceiptListRow } from "@/server/payments/receipts";
import { cairoDateTime } from "./labels";

/**
 * The «المدفوعات» page's receipts (spec 2026-12-14-payments-design §5.9): a date range and a
 * search, the total without cancelled receipts, and each receipt linking to its slip.
 * `showBranch` adds the branch column ("All branches"); `limit` is the most rows shown.
 */
export function ReceiptsList({
  rows,
  total,
  limit,
  filters,
  showBranch,
}: {
  rows: ReceiptListRow[];
  total: number;
  limit: number;
  filters: { from: string; to: string; q: string };
  showBranch: boolean;
}) {
  const { t, locale } = useI18n();
  const l = t.payments.list;
  return (
    <div className="flex flex-col gap-4">
      <form
        method="get"
        role="search"
        action={localizePath(locale, "/admin/payments")}
        className="grid items-end gap-3 rounded-xl bg-card p-4 ring-1 ring-foreground/10 sm:grid-cols-[auto_auto_1fr_auto]"
      >
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="receipts-from">{l.from}</Label>
          <Input id="receipts-from" type="date" name="from" defaultValue={filters.from} />
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="receipts-to">{l.to}</Label>
          <Input id="receipts-to" type="date" name="to" defaultValue={filters.to} />
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="receipts-q">{l.searchLabel}</Label>
          <Input id="receipts-q" name="q" dir="auto" maxLength={80} autoComplete="off" defaultValue={filters.q} />
        </div>
        <Button type="submit">{l.apply}</Button>
      </form>

      <p className="flex flex-wrap items-baseline gap-2 rounded-xl bg-muted p-4">
        <span>{l.total}</span>
        <bdi className="text-xl font-black tabular-nums">{formatMoneyPiasters(total, locale)}</bdi>
      </p>

      {rows.length === 0 ? (
        <p className="text-sm text-muted-foreground">{l.empty}</p>
      ) : (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead className="text-start">{l.col.no}</TableHead>
              <TableHead className="text-start">{l.col.date}</TableHead>
              <TableHead className="text-start">{l.col.student}</TableHead>
              <TableHead className="text-start">{l.col.amount}</TableHead>
              <TableHead className="text-start">{l.col.by}</TableHead>
              {showBranch && <TableHead className="text-start">{l.col.branch}</TableHead>}
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((r) => {
              const at = cairoDateTime(r.receivedAt, locale);
              return (
                <TableRow key={r.paymentId}>
                  <TableCell>
                    <span className="flex items-center gap-2">
                      <Link
                        href={localizePath(locale, `/receipt/${r.paymentId}`)}
                        target="_blank"
                        prefetch={false}
                        aria-label={interpolate(l.open, { no: r.receiptNo })}
                        className="font-bold underline underline-offset-4"
                      >
                        {r.receiptNo}
                      </Link>
                      {r.voided && <Badge variant="destructive">{l.voided}</Badge>}
                    </span>
                  </TableCell>
                  <TableCell>
                    {at.date} · <bdi dir="ltr">{at.time}</bdi>
                  </TableCell>
                  <TableCell>
                    <bdi className="font-medium">{r.studentName}</bdi> ·{" "}
                    <bdi className="text-muted-foreground">{r.studentCode}</bdi>
                  </TableCell>
                  <TableCell className={r.voided ? "text-muted-foreground line-through" : "font-bold"}>
                    <bdi>{formatMoneyPiasters(r.amount, locale)}</bdi>
                  </TableCell>
                  <TableCell>{r.receivedBy && <bdi>{r.receivedBy}</bdi>}</TableCell>
                  {showBranch && (
                    <TableCell>
                      <bdi>{localName({ name: r.branchName, nameEn: r.branchNameEn }, locale)}</bdi>
                    </TableCell>
                  )}
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      )}
      {rows.length >= limit && (
        <p className="text-sm text-muted-foreground">{interpolate(l.capped, { max: formatNumber(limit, locale) })}</p>
      )}
    </div>
  );
}
