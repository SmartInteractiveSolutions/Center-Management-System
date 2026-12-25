import type { Metadata } from "next";
import { Suspense } from "react";
import { AdminNotFound } from "@/components/AdminNotFound";
import { PhonesManager } from "@/components/phones/PhonesManager";
import { db } from "@/db/client";
import { DEFAULT_LOCALE, isLocale } from "@/i18n/config";
import { getDictionary } from "@/i18n/get-dictionary";
import { parseDesktopAppUrl } from "@/lib/desktop-app";
import { canManageBranches } from "@/lib/roles";
import { SENDER_SILENT_MS } from "@/lib/whatsapp/phones";
import { listBranches } from "@/server/branches/branches";
import { guardPage } from "@/server/guard";
import { listPhones } from "@/server/whatsapp/phones";
import { listSenders } from "@/server/whatsapp/senders";

export async function generateMetadata({
  params,
}: Pick<PageProps<"/[lang]/admin/phones">, "params">): Promise<Metadata> {
  const { lang } = await params;
  const dict = await getDictionary(isLocale(lang) ? lang : DEFAULT_LOCALE);
  return { title: dict.meta.titles.phones };
}

/** The WhatsApp phones campaigns are sent from: developer and owner only. Guards itself (see layout). */
export default function PhonesPage() {
  return (
    <div className="mx-auto flex w-full max-w-4xl flex-col gap-6 px-4 py-5 md:px-8 md:py-8">
      <Suspense fallback={<div aria-hidden className="min-h-64" />}>
        <Phones />
      </Suspense>
    </div>
  );
}

async function Phones() {
  const guard = await guardPage(canManageBranches);
  if (!guard) return <AdminNotFound />;
  const [branches, phones, senders] = await Promise.all([
    listBranches(db, guard.actor),
    listPhones(db, guard.actor),
    listSenders(db, guard.actor),
  ]);
  const silentSince = new Date().getTime() - SENDER_SILENT_MS;
  return (
    <PhonesManager
      branches={branches.map(({ id, name, nameEn }) => ({ id, name, nameEn }))}
      phones={phones}
      senders={senders.map((s) => ({ ...s, on: !!s.lastSeenAt && s.lastSeenAt.getTime() >= silentSince }))}
      appUrl={parseDesktopAppUrl(process.env.DESKTOP_APP_URL)?.url ?? null}
    />
  );
}
