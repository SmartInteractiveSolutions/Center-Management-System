import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { AdminNotFound } from "@/components/AdminNotFound";
import { dueDateText, requirementTargetText } from "@/components/payments/labels";
import { RequirementDialog } from "@/components/payments/RequirementForm";
import { Badge } from "@/components/ui/badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { db } from "@/db/client";
import { DEFAULT_LOCALE, isLocale, localizePath } from "@/i18n/config";
import { currentLocale } from "@/i18n/current-locale";
import { formatNumber } from "@/i18n/format";
import { getDictionary } from "@/i18n/get-dictionary";
import { localName } from "@/i18n/local-name";
import { cairoDate } from "@/lib/cairo-today";
import { formatMoneyPiasters } from "@/lib/money";
import { can } from "@/lib/permissions";
import { guardPage } from "@/server/guard";
import { listRequirements, requirementOptions } from "@/server/payments/requirements";
import { PaymentsTabs } from "../PaymentsTabs";

type Props = PageProps<"/[lang]/admin/payments/requirements">;

export async function generateMetadata({ params }: Pick<Props, "params">): Promise<Metadata> {
  const { lang } = await params;
  const dict = await getDictionary(isLocale(lang) ? lang : DEFAULT_LOCALE);
  return { title: dict.meta.titles.requirements };
}

/**
 * «متطلبات الدفع» (spec 2026-12-14-payments-design §5.8): the one-off charges with who paid;
 * with `payments.edit` in one branch, «بند جديد». The guard and the data sit under Suspense
 * (see layout).
 */
export default function RequirementsPage() {
  return (
    <div className="mx-auto flex w-full max-w-5xl flex-col gap-6 px-4 py-5 md:px-8 md:py-8">
      <Suspense fallback={<div aria-hidden className="min-h-64" />}>
        <Requirements />
      </Suspense>
    </div>
  );
}

async function Requirements() {
  const guard = await guardPage("payments.view");
  if (!guard) return <AdminNotFound />;
  const { actor, scope } = guard;
  const locale = await currentLocale();
  const t = (await getDictionary(locale)).client.payments;
  const r = t.requirements;
  const one = scope.kind === "one";
  const canEdit = can(actor, "payments.edit");
  const [rows, options] = await Promise.all([
    listRequirements(db, actor, scope),
    one && canEdit ? requirementOptions(db, actor, scope) : null,
  ]);

  return (
    <>
      <div>
        <h1 className="text-2xl font-black">{t.title}</h1>
        <p className="text-sm text-muted-foreground">{r.intro}</p>
      </div>
      <PaymentsTabs locale={locale} active="requirements" t={t.tabs} />
      {!one && canEdit && <p className="rounded-xl bg-muted p-4 text-sm text-muted-foreground">{r.chooseBranch}</p>}
      {options && one && (
        <RequirementDialog
          // Another branch has other groups, levels and students.
          key={scope.centerId}
          options={options}
          today={cairoDate(new Date())}
          canSearch={can(actor, "students.view")}
        />
      )}
      {rows.length === 0 ? (
        <p className="text-sm text-muted-foreground">{r.empty}</p>
      ) : (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead className="text-start">{r.col.title}</TableHead>
              <TableHead className="text-start">{r.col.target}</TableHead>
              <TableHead className="text-start">{r.col.amount}</TableHead>
              <TableHead className="text-start">{r.col.due}</TableHead>
              <TableHead className="text-start">{r.col.charged}</TableHead>
              <TableHead className="text-start">{r.col.paid}</TableHead>
              <TableHead className="text-start">{r.col.collected}</TableHead>
              {!one && <TableHead className="text-start">{r.col.branch}</TableHead>}
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((q) => (
              <TableRow key={q.id}>
                <TableCell className="min-w-40 whitespace-normal">
                  <span className="flex flex-wrap items-center gap-2">
                    <Link
                      href={localizePath(locale, `/admin/payments/requirements/${q.id}`)}
                      className="font-bold underline underline-offset-4"
                    >
                      <bdi>{q.title}</bdi>
                    </Link>
                    {q.optional && <Badge variant="secondary">{r.optional}</Badge>}
                  </span>
                </TableCell>
                <TableCell className="min-w-40 whitespace-normal">
                  <bdi>{requirementTargetText(r, q)}</bdi>
                </TableCell>
                <TableCell>
                  <bdi>{formatMoneyPiasters(q.amount, locale)}</bdi>
                </TableCell>
                <TableCell>{dueDateText(q.dueDate, locale)}</TableCell>
                <TableCell className="tabular-nums">{formatNumber(q.counts.charged, locale)}</TableCell>
                <TableCell className="tabular-nums">{formatNumber(q.counts.paid, locale)}</TableCell>
                <TableCell className="font-bold">
                  <bdi>{formatMoneyPiasters(q.counts.collected, locale)}</bdi>
                </TableCell>
                {!one && (
                  <TableCell>
                    <bdi>{localName({ name: q.branchName, nameEn: q.branchNameEn }, locale)}</bdi>
                  </TableCell>
                )}
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
    </>
  );
}
