import type { Metadata } from "next";
import { WalletIcon } from "lucide-react";
import Link from "next/link";
import { Suspense } from "react";
import { AdminNotFound } from "@/components/AdminNotFound";
import { ReceiptsList } from "@/components/payments/ReceiptsList";
import { buttonVariants } from "@/components/ui/button";
import { db } from "@/db/client";
import { DEFAULT_LOCALE, isLocale, localizePath } from "@/i18n/config";
import { currentLocale } from "@/i18n/current-locale";
import { getDictionary } from "@/i18n/get-dictionary";
import { cairoDate } from "@/lib/cairo-today";
import { can } from "@/lib/permissions";
import { guardPage } from "@/server/guard";
import { listReceipts, RECEIPTS_LIMIT } from "@/server/payments/receipts";
import { isIsoDate } from "@/server/students/enrollments";
import { PaymentsTabs } from "./PaymentsTabs";

type Props = PageProps<"/[lang]/admin/payments">;

export async function generateMetadata({ params }: Pick<Props, "params">): Promise<Metadata> {
  const { lang } = await params;
  const dict = await getDictionary(isLocale(lang) ? lang : DEFAULT_LOCALE);
  return { title: dict.meta.titles.payments };
}

/** «المدفوعات» (spec 2026-12-14-payments-design §5.9). The guard and the data sit under Suspense (see layout). */
export default function PaymentsPage({ searchParams }: Pick<Props, "searchParams">) {
  return (
    <div className="mx-auto flex w-full max-w-5xl flex-col gap-6 px-4 py-5 md:px-8 md:py-8">
      <Suspense fallback={<div aria-hidden className="min-h-64" />}>
        <Payments searchParams={searchParams} />
      </Suspense>
    </div>
  );
}

/** The first value of a query parameter, trimmed; empty when absent. */
const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v)?.trim() ?? "";

async function Payments({ searchParams }: Pick<Props, "searchParams">) {
  const guard = await guardPage("payments.view");
  if (!guard) return <AdminNotFound />;
  const { actor, scope } = guard;
  const locale = await currentLocale();
  const t = (await getDictionary(locale)).client.payments;

  const sp = await searchParams;
  // Today (Cairo) unless a real date is asked for; a range given backwards is read forwards.
  const today = cairoDate(new Date());
  const date = (v: string) => (isIsoDate(v) ? v : today);
  const [from, to] = [date(first(sp.from)), date(first(sp.to))].sort();
  const q = first(sp.q).slice(0, 80);
  const { rows, total } = await listReceipts(db, actor, scope, { from, to, search: q });

  return (
    <>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-black">{t.title}</h1>
          <p className="text-sm text-muted-foreground">{t.intro}</p>
        </div>
        {can(actor, "payments.add") && (
          <Link href={localizePath(locale, "/admin/payments/collect")} className={buttonVariants()}>
            <WalletIcon aria-hidden />
            {t.collectLink}
          </Link>
        )}
      </div>
      <PaymentsTabs locale={locale} active="receipts" t={t.tabs} />
      <ReceiptsList
        // The form's fields are uncontrolled: another query mounts them with its own values.
        key={`${from}|${to}|${q}`}
        rows={rows}
        total={total}
        limit={RECEIPTS_LIMIT}
        filters={{ from, to, q }}
        showBranch={scope.kind === "all"}
      />
    </>
  );
}
