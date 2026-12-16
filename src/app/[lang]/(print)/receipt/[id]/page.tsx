import type { Metadata } from "next";
import { Suspense } from "react";
import { AdminNotFound } from "@/components/AdminNotFound";
import { PrintReceipt } from "@/components/payments/PrintReceipt";
import { ReceiptSlip } from "@/components/payments/ReceiptSlip";
import { db } from "@/db/client";
import { DEFAULT_LOCALE, isLocale } from "@/i18n/config";
import { currentLocale } from "@/i18n/current-locale";
import { getDictionary } from "@/i18n/get-dictionary";
import { guardPage, loadOrNull } from "@/server/guard";
import { getReceipt } from "@/server/payments/receipts";

type Props = PageProps<"/[lang]/receipt/[id]">;

export async function generateMetadata({ params }: Pick<Props, "params">): Promise<Metadata> {
  const { lang } = await params;
  const dict = await getDictionary(isLocale(lang) ? lang : DEFAULT_LOCALE);
  return { title: dict.meta.titles.receipt, robots: { index: false } };
}

/** One receipt as an 80 mm slip (spec 2026-12-14-payments-design §5.6). `?print=1` prints it at once. */
export default function ReceiptPage({ params, searchParams }: Props) {
  return (
    <Suspense fallback={null}>
      <Receipt params={params} searchParams={searchParams} />
    </Suspense>
  );
}

async function Receipt({ params, searchParams }: Props) {
  const guard = await guardPage("payments.view");
  if (!guard) return <AdminNotFound />;
  const { id } = await params;
  // Another branch's receipt (or a malformed id) is not found.
  const receipt = await loadOrNull(() => getReceipt(db, guard.actor, guard.scope, id));
  if (!receipt) return <AdminNotFound />;
  const { print } = await searchParams;
  const locale = await currentLocale();
  const dict = await getDictionary(locale);
  const t = dict.client.payments.receipt;
  return (
    <>
      <PrintReceipt label={t.print} auto={print === "1"} />
      <ReceiptSlip receipt={receipt} locale={locale} t={t} centreName={dict.meta.siteName} />
    </>
  );
}
