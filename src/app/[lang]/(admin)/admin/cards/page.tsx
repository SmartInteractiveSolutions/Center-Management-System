import type { Metadata } from "next";
import { Suspense } from "react";
import { AdminNotFound } from "@/components/AdminNotFound";
import { CardBatchesManager } from "@/components/cards/CardBatchesManager";
import { db } from "@/db/client";
import { DEFAULT_LOCALE, isLocale } from "@/i18n/config";
import { getDictionary } from "@/i18n/get-dictionary";
import { canManageCards } from "@/lib/permissions";
import { guardPage } from "@/server/guard";
import { branchCardSummary, listCardBatches } from "@/server/students/cards";

export async function generateMetadata({
  params,
}: Pick<PageProps<"/[lang]/admin/cards">, "params">): Promise<Metadata> {
  const { lang } = await params;
  const dict = await getDictionary(isLocale(lang) ? lang : DEFAULT_LOCALE);
  return { title: dict.meta.titles.cards };
}

/** «الكروت»: card batches of the chosen branch; the developer, the owner and managers. Guards itself (see layout). */
export default function CardsPage() {
  return (
    <div className="mx-auto flex w-full max-w-4xl flex-col gap-6 px-4 py-5 md:px-8 md:py-8">
      <Suspense fallback={<div aria-hidden className="min-h-64" />}>
        <Cards />
      </Suspense>
    </div>
  );
}

async function Cards() {
  const guard = await guardPage(canManageCards);
  if (!guard) return <AdminNotFound />;
  const [batches, summary] = await Promise.all([
    listCardBatches(db, guard.actor, guard.scope),
    branchCardSummary(db, guard.actor, guard.scope),
  ]);
  return <CardBatchesManager batches={batches} summary={summary} canCreate={guard.scope.kind === "one"} />;
}
