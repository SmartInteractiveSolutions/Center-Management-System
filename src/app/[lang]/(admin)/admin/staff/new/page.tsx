import type { Metadata } from "next";
import { ArrowLeft } from "lucide-react";
import Link from "next/link";
import { Suspense } from "react";
import { AdminNotFound } from "@/components/AdminNotFound";
import { AccountForm } from "@/components/staff/AccountForm";
import { db } from "@/db/client";
import { DEFAULT_LOCALE, isLocale, localizePath } from "@/i18n/config";
import { currentLocale } from "@/i18n/current-locale";
import { getDictionary } from "@/i18n/get-dictionary";
import { creatableRoles } from "@/lib/accounts";
import { ownerExists } from "@/server/accounts";
import { guardPage } from "@/server/guard";
import { listAssignableSets } from "@/server/permission-sets";

export async function generateMetadata({
  params,
}: Pick<PageProps<"/[lang]/admin/staff/new">, "params">): Promise<Metadata> {
  const { lang } = await params;
  const dict = await getDictionary(isLocale(lang) ? lang : DEFAULT_LOCALE);
  return { title: dict.meta.titles.staff };
}

/** A new account. Guards itself (see layout). */
export default function NewStaffPage() {
  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col gap-6 px-4 py-5 md:px-8 md:py-8">
      <Suspense fallback={<div aria-hidden className="min-h-64" />}>
        <NewStaff />
      </Suspense>
    </div>
  );
}

async function NewStaff() {
  const guard = await guardPage("staff.add");
  if (!guard) return <AdminNotFound />;
  const { actor, scope } = guard;
  const locale = await currentLocale();
  const dict = await getDictionary(locale);
  const s = dict.client.staff;

  const creatable = creatableRoles(actor, await ownerExists(db));
  if (creatable.length === 0) return <AdminNotFound />;
  // In "all branches" only the owner (no branch) can be created, and only by the developer.
  const roles = scope.kind === "all" ? creatable.filter((r) => r === "owner") : creatable;

  const back = (
    <Link
      href={localizePath(locale, "/admin/staff")}
      className="inline-flex w-fit items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground"
    >
      <ArrowLeft aria-hidden className="size-4 rtl:rotate-180" />
      {s.back}
    </Link>
  );

  if (roles.length === 0) {
    return (
      <>
        {back}
        <h1 className="text-2xl font-black">{s.addTitle}</h1>
        <p className="rounded-xl bg-muted p-4 text-sm text-muted-foreground">{s.chooseBranch}</p>
      </>
    );
  }

  // Interim until Task 7: the sets this actor may give in the chosen branch.
  const sets = scope.kind === "one" ? await listAssignableSets(db, actor, scope.centerId) : [];

  return (
    <>
      {back}
      <div>
        <h1 className="text-2xl font-black">{s.addTitle}</h1>
        <p className="text-sm text-muted-foreground">{s.addDescription}</p>
      </div>
      <AccountForm
        roles={roles}
        sets={sets.map(({ id, name, nameEn, centerId }) => ({ id, name, nameEn, centerId }))}
      />
    </>
  );
}
