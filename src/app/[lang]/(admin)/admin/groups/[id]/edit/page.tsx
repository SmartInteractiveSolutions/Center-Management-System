import type { Metadata } from "next";
import { ArrowLeft } from "lucide-react";
import Link from "next/link";
import { Suspense } from "react";
import { AdminNotFound } from "@/components/AdminNotFound";
import { GroupForm } from "@/components/groups/GroupForm";
import { db } from "@/db/client";
import { DEFAULT_LOCALE, isLocale, localizePath } from "@/i18n/config";
import { currentLocale } from "@/i18n/current-locale";
import { getDictionary } from "@/i18n/get-dictionary";
import { guardPage, loadOrNull, parseId } from "@/server/guard";
import { getGroup, groupFormOptions } from "@/server/setup/groups";

type Props = PageProps<"/[lang]/admin/groups/[id]/edit">;

export async function generateMetadata({ params }: Pick<Props, "params">): Promise<Metadata> {
  const { lang } = await params;
  const dict = await getDictionary(isLocale(lang) ? lang : DEFAULT_LOCALE);
  return { title: dict.meta.titles.groups };
}

/** Edit a group. The shell is static; the id is read under Suspense (see layout). */
export default function EditGroupPage({ params }: Pick<Props, "params">) {
  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col gap-6 px-4 py-5 md:px-8 md:py-8">
      <Suspense fallback={<div aria-hidden className="min-h-64" />}>
        <EditGroup params={params} />
      </Suspense>
    </div>
  );
}

async function EditGroup({ params }: Pick<Props, "params">) {
  const guard = await guardPage("groups.manage");
  if (!guard) return <AdminNotFound />;
  const { actor, scope } = guard;
  const { id } = await params;
  const group = await loadOrNull(() => getGroup(db, actor, scope, parseId(id)));
  if (!group) return <AdminNotFound />;

  const locale = await currentLocale();
  const s = (await getDictionary(locale)).client.groups;
  // The pickers come from the group's own branch (as loaded through the scope), never from the URL or the form.
  const options = await groupFormOptions(db, actor, group.centerId, group.teacher.id);

  return (
    <>
      <Link
        href={localizePath(locale, `/admin/groups/${group.id}`)}
        className="inline-flex w-fit items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground"
      >
        <ArrowLeft aria-hidden className="size-4 rtl:rotate-180" />
        {s.back}
      </Link>
      <div>
        <h1 className="text-2xl font-black">{s.editTitle}</h1>
        <p className="text-sm text-muted-foreground">{s.editDescription}</p>
      </div>
      <GroupForm key={group.id} group={group} options={options} />
    </>
  );
}
