import type { Metadata } from "next";
import { Suspense } from "react";
import { AdminNotFound } from "@/components/AdminNotFound";
import { TermCleanupPanel } from "@/components/students/TermCleanupPanel";
import { db } from "@/db/client";
import { DEFAULT_LOCALE, isLocale } from "@/i18n/config";
import { getDictionary } from "@/i18n/get-dictionary";
import { canRunTermCleanup } from "@/lib/permissions";
import { guardPage } from "@/server/guard";
import { scopeCenter } from "@/server/scope";
import { listTermCleanups, termCleanupPreview } from "@/server/students/term-cleanup";

export async function generateMetadata({
  params,
}: Pick<PageProps<"/[lang]/admin/new-term">, "params">): Promise<Metadata> {
  const { lang } = await params;
  const dict = await getDictionary(isLocale(lang) ? lang : DEFAULT_LOCALE);
  return { title: dict.meta.titles.newTerm };
}

/** «ترم جديد»: the chosen branch's new-term clean-up; the developer, the owner and managers. Guards itself (see layout). */
export default function NewTermPage() {
  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col gap-6 px-4 py-5 md:px-8 md:py-8">
      <Suspense fallback={<div aria-hidden className="min-h-64" />}>
        <NewTerm />
      </Suspense>
    </div>
  );
}

async function NewTerm() {
  const guard = await guardPage(canRunTermCleanup);
  if (!guard) return <AdminNotFound />;
  const { actor, scope } = guard;
  if (scope.kind === "all") return <TermCleanupPanel branch={null} />;
  const [center, counts, cleanups] = await Promise.all([
    scopeCenter(db, scope),
    termCleanupPreview(db, actor, scope),
    listTermCleanups(db, actor, scope),
  ]);
  if (!center) return <AdminNotFound />;
  return (
    <TermCleanupPanel
      branch={{
        id: scope.centerId,
        name: center.name,
        nameEn: center.nameEn,
        counts,
        pending: cleanups.find((c) => c.status === "pending") ?? null,
        history: cleanups.filter((c) => c.status !== "pending"),
      }}
    />
  );
}
