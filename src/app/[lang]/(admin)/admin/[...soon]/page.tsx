import { ArrowLeft, Construction } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { AdminNotFound } from "@/components/AdminNotFound";
import { NAV_GROUPS, isSoonHref, soonPageVisible } from "@/components/shell/nav";
import { DEFAULT_LOCALE, isLocale, localizePath } from "@/i18n/config";
import { currentLocale } from "@/i18n/current-locale";
import { getDictionary, type Dictionary } from "@/i18n/get-dictionary";
import { guardPage } from "@/server/guard";

type SoonProps = PageProps<"/[lang]/admin/[...soon]">;

/** The page's title: its navigation label, or the dedicated key for pages outside the sidebar. */
function titleFor(dict: Dictionary, path: string): string {
  const item = NAV_GROUPS.flatMap((g) => g.items).find((i) => i.href === path);
  return item ? dict.nav.items[item.key] : dict.soon.changePassword;
}

export async function generateMetadata({ params }: Pick<SoonProps, "params">): Promise<Metadata> {
  const { lang, soon } = await params;
  const path = `/admin/${soon.join("/")}`;
  if (!isSoonHref(path)) return {};
  const dict = await getDictionary(isLocale(lang) ? lang : DEFAULT_LOCALE);
  return { title: titleFor(dict, path) };
}

/**
 * Placeholder for admin sections that are not built yet. Only the paths the navigation
 * knows about; every other /admin/* path is not found. Guards itself (see layout).
 */
export default function SoonPage({ params }: Pick<SoonProps, "params">) {
  return (
    <div className="flex flex-1 items-center justify-center px-4 py-12">
      <Suspense fallback={<div className="h-72 w-full max-w-md" aria-hidden />}>
        <Soon params={params} />
      </Suspense>
    </div>
  );
}

async function Soon({ params }: Pick<SoonProps, "params">) {
  const guard = await guardPage();
  const { soon } = await params;
  const path = `/admin/${soon.join("/")}`;
  if (!guard || !soonPageVisible(guard.actor, path)) return <AdminNotFound />;
  const locale = await currentLocale();
  const dict = await getDictionary(locale);
  return (
    <section className="flex w-full max-w-md flex-col items-center gap-4 rounded-3xl bg-white p-8 text-center shadow-[0_6px_18px_-8px_rgb(74_35_18/0.22)] ring-1 ring-brown-800/5 dark:bg-card dark:text-card-foreground dark:ring-white/10">
      <span className="grid size-18 place-items-center rounded-full bg-brand-100 text-brand-800 dark:bg-white/10 dark:text-brand-200">
        <Construction className="size-9" aria-hidden />
      </span>
      <p className="text-sm font-bold text-brown-500 dark:text-muted-foreground">
        {titleFor(dict, path)}
      </p>
      <h1 className="text-2xl font-black text-brown-800 dark:text-foreground">{dict.soon.title}</h1>
      <p className="text-brown-500 dark:text-muted-foreground">{dict.soon.body}</p>
      <Link
        href={localizePath(locale, "/admin")}
        className="mt-2 inline-flex items-center gap-2 rounded-xl bg-primary px-4 py-2.5 font-bold text-primary-foreground transition-colors outline-none hover:bg-brand-600 focus-visible:ring-3 focus-visible:ring-ring/60 focus-visible:ring-offset-2"
      >
        <ArrowLeft aria-hidden className="size-4 rtl:rotate-180" />
        {dict.soon.back}
      </Link>
    </section>
  );
}
