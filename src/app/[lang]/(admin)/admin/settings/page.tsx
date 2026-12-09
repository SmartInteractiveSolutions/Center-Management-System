import type { Metadata } from "next";
import { Suspense } from "react";
import { AdminNotFound } from "@/components/AdminNotFound";
import { NamedItemsManager } from "@/components/settings/NamedItemsManager";
import { db } from "@/db/client";
import { currentLocale } from "@/i18n/current-locale";
import { DEFAULT_LOCALE, isLocale } from "@/i18n/config";
import { getDictionary } from "@/i18n/get-dictionary";
import { areaRights } from "@/lib/permissions";
import { guardPage } from "@/server/guard";
import { listLevels } from "@/server/setup/levels";
import { listSubjects } from "@/server/setup/subjects";

export async function generateMetadata({
  params,
}: Pick<PageProps<"/[lang]/admin/settings">, "params">): Promise<Metadata> {
  const { lang } = await params;
  const dict = await getDictionary(isLocale(lang) ? lang : DEFAULT_LOCALE);
  return { title: dict.meta.titles.settings };
}

/** Settings: levels and subjects of the chosen branch. Guards itself (see layout). */
export default function SettingsPage() {
  return (
    <div className="mx-auto flex w-full max-w-4xl flex-col gap-8 px-4 py-5 md:px-8 md:py-8">
      <Suspense fallback={<div aria-hidden className="min-h-64" />}>
        <Settings />
      </Suspense>
    </div>
  );
}

async function Settings() {
  const guard = await guardPage("levels.view");
  if (!guard) return <AdminNotFound />;
  const { actor, scope } = guard;
  const [levels, subjects] = await Promise.all([
    listLevels(db, actor, scope),
    listSubjects(db, actor, scope),
  ]);
  const dict = await getDictionary(await currentLocale());
  const canAdd = scope.kind === "one";
  const rights = areaRights(actor, "levels");
  return (
    <>
      <h1 className="text-2xl font-black">{dict.client.settings.title}</h1>
      <NamedItemsManager kind="levels" items={levels} canAdd={canAdd} rights={rights} />
      <NamedItemsManager kind="subjects" items={subjects} canAdd={canAdd} rights={rights} />
    </>
  );
}
