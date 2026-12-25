import type { Metadata } from "next";
import { ArrowLeft } from "lucide-react";
import Link from "next/link";
import { Suspense } from "react";
import { AdminNotFound } from "@/components/AdminNotFound";
import { CampaignView } from "@/components/campaigns/CampaignView";
import { RecipientsTable } from "@/components/campaigns/RecipientsTable";
import { db } from "@/db/client";
import { DEFAULT_LOCALE, isLocale, localizePath } from "@/i18n/config";
import { currentLocale } from "@/i18n/current-locale";
import { getDictionary } from "@/i18n/get-dictionary";
import { SHOWN_STATUSES } from "@/lib/campaigns/shown-status";
import { can } from "@/lib/permissions";
import { getCampaign } from "@/server/campaigns/campaigns";
import { guardPage, loadOrNull, parseId } from "@/server/guard";

type Props = PageProps<"/[lang]/admin/campaigns/[id]">;

export async function generateMetadata({ params }: Pick<Props, "params">): Promise<Metadata> {
  const { lang } = await params;
  const dict = await getDictionary(isLocale(lang) ? lang : DEFAULT_LOCALE);
  return { title: dict.meta.titles.campaigns };
}

/** One campaign: progress, actions and its numbers. The shell is static; the id is read under Suspense (see layout). */
export default function CampaignPage({ params, searchParams }: Pick<Props, "params" | "searchParams">) {
  return (
    <div className="mx-auto flex w-full max-w-4xl flex-col gap-6 px-4 py-5 md:px-8 md:py-8">
      <Suspense fallback={<div aria-hidden className="min-h-64" />}>
        <Campaign params={params} searchParams={searchParams} />
      </Suspense>
    </div>
  );
}

/** The first value of a query parameter, if it is text. */
function first(v: string | string[] | undefined): string | undefined {
  const s = Array.isArray(v) ? v[0] : v;
  return typeof s === "string" ? s : undefined;
}

async function Campaign({ params, searchParams }: Pick<Props, "params" | "searchParams">) {
  const guard = await guardPage("campaigns.view");
  if (!guard) return <AdminNotFound />;
  const { actor, scope } = guard;
  const { id } = await params;
  const sp = await searchParams;
  const rawStatus = first(sp.status);
  const status = SHOWN_STATUSES.find((s) => s === rawStatus); // anything else is ignored
  const rawPage = Number(first(sp.page));
  const page = Number.isInteger(rawPage) && rawPage > 0 ? rawPage : 1;

  const campaign = await loadOrNull(() => getCampaign(db, actor, scope, parseId(id), { status, page }));
  if (!campaign) return <AdminNotFound />;
  const locale = await currentLocale();
  const t = (await getDictionary(locale)).client.campaigns;

  return (
    <>
      <Link
        href={localizePath(locale, "/admin/campaigns")}
        className="inline-flex w-fit items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground"
      >
        <ArrowLeft aria-hidden className="size-4 rtl:rotate-180" />
        {t.back}
      </Link>
      <CampaignView
        campaign={{
          id: campaign.id,
          name: campaign.name,
          status: campaign.status,
          message: campaign.message,
          attachments: campaign.attachments,
          counts: campaign.counts,
          total: campaign.total,
          createdAt: campaign.createdAt,
          startedAt: campaign.startedAt,
          finishedAt: campaign.finishedAt,
          pausedReason: campaign.pausedReason,
          failedUnclear: campaign.failedUnclear,
          unclearTooSoon: campaign.unclearTooSoon,
          phones: campaign.phones,
          phoneIds: campaign.phoneIds,
        }}
        rights={{
          add: can(actor, "campaigns.add"),
          edit: can(actor, "campaigns.edit"),
          delete: can(actor, "campaigns.delete"),
        }}
      />
      <RecipientsTable
        campaignId={campaign.id}
        rows={campaign.recipients}
        counts={campaign.counts}
        total={campaign.total}
        filter={campaign.filter}
        page={campaign.page}
        pageCount={campaign.pageCount}
        locale={locale}
        t={t}
      />
    </>
  );
}
