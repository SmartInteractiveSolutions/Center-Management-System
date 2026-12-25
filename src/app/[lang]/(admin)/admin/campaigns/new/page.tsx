import type { Metadata } from "next";
import { ArrowLeft } from "lucide-react";
import Link from "next/link";
import { Suspense } from "react";
import { AdminNotFound } from "@/components/AdminNotFound";
import { NewCampaignForm } from "@/components/campaigns/NewCampaignForm";
import { db } from "@/db/client";
import { DEFAULT_LOCALE, isLocale, localizePath } from "@/i18n/config";
import { currentLocale } from "@/i18n/current-locale";
import { getDictionary } from "@/i18n/get-dictionary";
import { canManageBranches } from "@/lib/roles";
import { phonesToPick } from "@/server/campaigns/campaigns";
import { guardPage } from "@/server/guard";

export async function generateMetadata({
  params,
}: Pick<PageProps<"/[lang]/admin/campaigns/new">, "params">): Promise<Metadata> {
  const { lang } = await params;
  const dict = await getDictionary(isLocale(lang) ? lang : DEFAULT_LOCALE);
  return { title: dict.meta.titles.campaigns };
}

/** A new campaign in the chosen branch. Guards itself (see layout). */
export default function NewCampaignPage() {
  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col gap-6 px-4 py-5 md:px-8 md:py-8">
      <Suspense fallback={<div aria-hidden className="min-h-64" />}>
        <NewCampaign />
      </Suspense>
    </div>
  );
}

async function NewCampaign() {
  const guard = await guardPage("campaigns.add");
  if (!guard) return <AdminNotFound />;
  const { actor, scope } = guard;
  const locale = await currentLocale();
  const t = (await getDictionary(locale)).client.campaigns;

  const heading = (
    <>
      <Link
        href={localizePath(locale, "/admin/campaigns")}
        className="inline-flex w-fit items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground"
      >
        <ArrowLeft aria-hidden className="size-4 rtl:rotate-180" />
        {t.back}
      </Link>
      <div>
        <h1 className="text-2xl font-black">{t.newTitle}</h1>
        <p className="text-sm text-muted-foreground">{t.newDescription}</p>
      </div>
    </>
  );

  if (scope.kind === "all") {
    return (
      <>
        {heading}
        <p className="rounded-xl bg-muted p-4 text-sm text-muted-foreground">{t.chooseBranch}</p>
      </>
    );
  }

  // The branch comes from the server-side scope, never from the URL or the form.
  const centerId = scope.centerId;
  const phones = await phonesToPick(db, actor, scope);
  if (phones.every((p) => p.block === "unlinked")) {
    // Only the developer and the owner link phones.
    return (
      <>
        {heading}
        <div className="flex flex-col gap-2 rounded-xl bg-muted p-4 text-sm">
          {canManageBranches(actor) ? (
            <>
              <p>{t.notConnected}</p>
              <Link href={localizePath(locale, "/admin/phones")} className="w-fit font-medium underline underline-offset-4">
                {t.connectLink}
              </Link>
            </>
          ) : (
            <p>{t.askOwner}</p>
          )}
        </div>
      </>
    );
  }

  return (
    <>
      {heading}
      <NewCampaignForm centerId={centerId} phones={phones} blobReady={!!process.env.BLOB_READ_WRITE_TOKEN} />
    </>
  );
}
