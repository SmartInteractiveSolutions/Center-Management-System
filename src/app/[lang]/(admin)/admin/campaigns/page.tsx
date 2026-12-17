import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { AdminNotFound } from "@/components/AdminNotFound";
import { CampaignsList } from "@/components/campaigns/CampaignsList";
import { Button } from "@/components/ui/button";
import { db } from "@/db/client";
import { DEFAULT_LOCALE, isLocale, localizePath } from "@/i18n/config";
import { currentLocale } from "@/i18n/current-locale";
import { getDictionary } from "@/i18n/get-dictionary";
import { can } from "@/lib/permissions";
import { listCampaigns, nudgeSending } from "@/server/campaigns/campaigns";
import { guardPage } from "@/server/guard";

export async function generateMetadata({
  params,
}: Pick<PageProps<"/[lang]/admin/campaigns">, "params">): Promise<Metadata> {
  const { lang } = await params;
  const dict = await getDictionary(isLocale(lang) ? lang : DEFAULT_LOCALE);
  return { title: dict.meta.titles.campaigns };
}

/** The branch's WhatsApp campaigns, newest first. The shell is static; the guard and the data sit under Suspense (see layout). */
export default function CampaignsPage() {
  return (
    <div className="mx-auto flex w-full max-w-4xl flex-col gap-6 px-4 py-5 md:px-8 md:py-8">
      <Suspense fallback={<div aria-hidden className="min-h-64" />}>
        <Campaigns />
      </Suspense>
    </div>
  );
}

async function Campaigns() {
  const guard = await guardPage("campaigns.view");
  if (!guard) return <AdminNotFound />;
  const { actor, scope } = guard;
  const locale = await currentLocale();
  const t = (await getDictionary(locale)).client.campaigns;
  const rows = await listCampaigns(db, actor, scope);
  nudgeSending(rows);

  return (
    <section aria-labelledby="campaigns-heading" className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 id="campaigns-heading" className="text-2xl font-black">
            {t.title}
          </h1>
          <p className="text-sm text-muted-foreground">{t.intro}</p>
        </div>
        {can(actor, "campaigns.add") && (
          <Button asChild>
            <Link href={localizePath(locale, "/admin/campaigns/new")}>{t.add}</Link>
          </Button>
        )}
      </div>
      <CampaignsList rows={rows} locale={locale} t={t} showBranch={scope.kind === "all"} />
    </section>
  );
}
