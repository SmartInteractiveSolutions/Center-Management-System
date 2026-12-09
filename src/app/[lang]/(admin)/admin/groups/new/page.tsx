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
import { can } from "@/lib/permissions";
import { guardPage } from "@/server/guard";
import { requireWriteCenter } from "@/server/scope";
import { groupFormOptions } from "@/server/setup/groups";

export async function generateMetadata({
  params,
}: Pick<PageProps<"/[lang]/admin/groups/new">, "params">): Promise<Metadata> {
  const { lang } = await params;
  const dict = await getDictionary(isLocale(lang) ? lang : DEFAULT_LOCALE);
  return { title: dict.meta.titles.groups };
}

/** A new group in the chosen branch. Guards itself (see layout). */
export default function NewGroupPage() {
  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col gap-6 px-4 py-5 md:px-8 md:py-8">
      <Suspense fallback={<div aria-hidden className="min-h-64" />}>
        <NewGroup />
      </Suspense>
    </div>
  );
}

async function NewGroup() {
  const guard = await guardPage("groups.add");
  if (!guard) return <AdminNotFound />;
  const locale = await currentLocale();
  const s = (await getDictionary(locale)).client.groups;

  const back = (
    <Link
      href={localizePath(locale, "/admin/groups")}
      className="inline-flex w-fit items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground"
    >
      <ArrowLeft aria-hidden className="size-4 rtl:rotate-180" />
      {s.back}
    </Link>
  );

  if (guard.scope.kind === "all") {
    return (
      <>
        {back}
        <h1 className="text-2xl font-black">{s.addTitle}</h1>
        <p className="rounded-xl bg-muted p-4 text-sm text-muted-foreground">{s.chooseBranch}</p>
      </>
    );
  }

  // The branch comes from the server-side scope, never from the URL or the form.
  const options = await groupFormOptions(db, guard.actor, requireWriteCenter(guard.scope));
  // Each link needs its page's view cell; without it the link would only lead to not-found.
  const missing = [
    options.levels.length === 0 && { text: s.needLevel, href: "/admin/settings", canFollow: can(guard.actor, "levels.view") },
    options.subjects.length === 0 && { text: s.needSubject, href: "/admin/settings", canFollow: can(guard.actor, "levels.view") },
    options.teachers.length === 0 && { text: s.needTeacher, href: "/admin/teachers", canFollow: can(guard.actor, "teachers.view") },
    options.rooms.length === 0 && { text: s.needRoom, href: "/admin/rooms", canFollow: can(guard.actor, "rooms.view") },
  ].filter((m): m is { text: string; href: string; canFollow: boolean } => !!m);

  return (
    <>
      {back}
      <div>
        <h1 className="text-2xl font-black">{s.addTitle}</h1>
        <p className="text-sm text-muted-foreground">{s.addDescription}</p>
      </div>
      {missing.length > 0 ? (
        <div className="flex flex-col gap-2 rounded-xl bg-muted p-4 text-sm">
          <p>{s.missingIntro}</p>
          <ul className="list-disc ps-5">
            {missing.map((m) => (
              <li key={m.text}>
                {m.canFollow ? (
                  <Link href={localizePath(locale, m.href)} className="font-medium underline underline-offset-4">
                    {m.text}
                  </Link>
                ) : (
                  m.text
                )}
              </li>
            ))}
          </ul>
        </div>
      ) : (
        <GroupForm group={null} options={options} />
      )}
    </>
  );
}
