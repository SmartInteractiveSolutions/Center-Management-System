import type { Metadata } from "next";
import { Suspense } from "react";
import { AdminNotFound } from "@/components/AdminNotFound";
import { PermissionSetsManager } from "@/components/permission-sets/PermissionSetsManager";
import { db } from "@/db/client";
import { DEFAULT_LOCALE, isLocale } from "@/i18n/config";
import { getDictionary } from "@/i18n/get-dictionary";
import { canManagePermissionSets } from "@/lib/permissions";
import { isAllCentersRole } from "@/lib/roles";
import { guardPage } from "@/server/guard";
import { listPermissionSets } from "@/server/permission-sets";
import { scopeCenter } from "@/server/scope";

export async function generateMetadata({
  params,
}: Pick<PageProps<"/[lang]/admin/permission-sets">, "params">): Promise<Metadata> {
  const { lang } = await params;
  const dict = await getDictionary(isLocale(lang) ? lang : DEFAULT_LOCALE);
  return { title: dict.meta.titles.permissionSets };
}

/** «صلاحيات»: the developer, the owner and managers. Guards itself (see layout). */
export default function PermissionSetsPage() {
  return (
    <div className="mx-auto flex w-full max-w-4xl flex-col gap-6 px-4 py-5 md:px-8 md:py-8">
      <Suspense fallback={<div aria-hidden className="min-h-64" />}>
        <PermissionSets />
      </Suspense>
    </div>
  );
}

async function PermissionSets() {
  const guard = await guardPage(canManagePermissionSets);
  if (!guard) return <AdminNotFound />;
  const [sets, branch] = await Promise.all([
    listPermissionSets(db, guard.actor, guard.scope),
    scopeCenter(db, guard.scope),
  ]);
  return (
    <PermissionSetsManager sets={sets} branch={branch} canChooseAll={isAllCentersRole(guard.actor.role)} />
  );
}
