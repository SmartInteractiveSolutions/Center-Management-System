import type { Metadata } from "next";
import { BranchList } from "@/components/site/BranchList";
import { currentLocale } from "@/i18n/current-locale";
import { getDictionary } from "@/i18n/get-dictionary";
import { siteAlternates } from "@/lib/site-url";
import { getSiteBranches } from "@/server/site/cached";

export async function generateMetadata(): Promise<Metadata> {
  const lang = await currentLocale();
  const dict = await getDictionary(lang);
  return {
    title: dict.meta.titles.siteBranches,
    description: dict.meta.descriptions.siteBranches,
    alternates: siteAlternates(lang, "/branches"),
  };
}

/** Every active branch, with its address and a map link. */
export default async function SiteBranches() {
  const locale = await currentLocale();
  const [dict, branches] = await Promise.all([getDictionary(locale), getSiteBranches()]);
  const t = dict.site.branches;

  return (
    <div className="relative isolate">
      <div
        aria-hidden
        className="pointer-events-none absolute inset-x-0 top-0 -z-10 h-80 bg-[radial-gradient(ellipse_55%_80%_at_50%_0%,rgba(247,148,29,.14),transparent_70%)] dark:bg-[radial-gradient(ellipse_55%_80%_at_50%_0%,rgba(142,74,34,.3),transparent_70%)]"
      />
      <div className="mx-auto w-full max-w-[1100px] px-5 pt-14 pb-24 md:pt-20">
        <h1 className="font-(family-name:--font-aref-ruqaa) text-[clamp(44px,6vw,72px)] leading-[1.1] font-bold">
          {t.title}
        </h1>
        <p className="mt-4 mb-10 max-w-[46ch] text-lg leading-[1.85] text-[#6B4A33] dark:text-cream/70">
          {t.lead}
        </p>
        <BranchList branches={branches} locale={locale} t={t} />
      </div>
    </div>
  );
}
