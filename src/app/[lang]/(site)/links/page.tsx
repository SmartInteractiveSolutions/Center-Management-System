import type { Metadata } from "next";
import { Suspense } from "react";
import { LinksHeader, LinksView } from "@/components/site/LinksView";
import { currentLocale } from "@/i18n/current-locale";
import { getDictionary } from "@/i18n/get-dictionary";
import { siteAlternates } from "@/lib/site-url";
import { getSiteBranches, getSiteLinks } from "@/server/site/cached";

export async function generateMetadata(): Promise<Metadata> {
  const lang = await currentLocale();
  const dict = await getDictionary(lang);
  return {
    title: dict.meta.titles.siteLinks,
    description: dict.meta.descriptions.siteLinks,
    alternates: siteAlternates(lang, "/links"),
  };
}

/**
 * The centre's links: the page the QR code on the back of the student card opens, so the
 * owner can change the links without reprinting. Public, no sign-in. The heading is the
 * static shell; the links and the branch phones stream in under <Suspense>.
 */
export default async function SiteLinksPage() {
  const locale = await currentLocale();
  const dict = await getDictionary(locale);
  const t = dict.site.links;
  return (
    <div className="mx-auto w-full max-w-[560px] px-5 pt-10 pb-20 md:pt-14">
      <LinksHeader siteName={dict.meta.siteName} lead={t.lead} />
      <Suspense fallback={<div aria-hidden className="min-h-64" />}>
        <LinksContent />
      </Suspense>
    </div>
  );
}

async function LinksContent() {
  const locale = await currentLocale();
  const [dict, links, branches] = await Promise.all([
    getDictionary(locale),
    getSiteLinks(),
    getSiteBranches(),
  ]);
  return <LinksView links={links} branches={branches} locale={locale} t={dict.site.links} />;
}
