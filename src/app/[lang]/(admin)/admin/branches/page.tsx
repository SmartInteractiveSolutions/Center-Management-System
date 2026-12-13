import type { Metadata } from "next";
import { Suspense } from "react";
import { AdminNotFound } from "@/components/AdminNotFound";
import { BranchesManager } from "@/components/branches/BranchesManager";
import { db } from "@/db/client";
import { DEFAULT_LOCALE, isLocale } from "@/i18n/config";
import { getDictionary } from "@/i18n/get-dictionary";
import { canManageBranches } from "@/lib/roles";
import { listBranches } from "@/server/branches/branches";
import { listDeletedBranches } from "@/server/branches/deletion";
import { guardPage } from "@/server/guard";
import { listWhatsAppConnections } from "@/server/whatsapp/connections";

export async function generateMetadata({
  params,
}: Pick<PageProps<"/[lang]/admin/branches">, "params">): Promise<Metadata> {
  const { lang } = await params;
  const dict = await getDictionary(isLocale(lang) ? lang : DEFAULT_LOCALE);
  return { title: dict.meta.titles.branches };
}

/** Branches: developer and owner only. Guards itself (see layout). */
export default function BranchesPage() {
  return (
    <div className="mx-auto flex w-full max-w-4xl flex-col gap-6 px-4 py-5 md:px-8 md:py-8">
      <Suspense fallback={<div aria-hidden className="min-h-64" />}>
        <Branches />
      </Suspense>
    </div>
  );
}

async function Branches() {
  const guard = await guardPage(canManageBranches);
  if (!guard) return <AdminNotFound />;
  const [branches, deleted, connections] = await Promise.all([
    listBranches(db, guard.actor),
    listDeletedBranches(db, guard.actor),
    listWhatsAppConnections(db, guard.actor),
  ]);
  const whatsapp = Object.fromEntries(branches.map((branch) => [branch.id, connections.get(branch.id) ?? null]));
  return <BranchesManager branches={branches} deleted={deleted} whatsapp={whatsapp} />;
}
