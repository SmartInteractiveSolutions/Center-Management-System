import { ArrowLeft, SearchX } from "lucide-react";
import Link from "next/link";
import type { Dictionary } from "@/i18n/get-dictionary";

/**
 * The not-found card, a `<section>` so it can sit inside a page's own `<main>`. Its button
 * goes to `homeHref`: the website's home for a public page, the dashboard in the admin.
 */
export function NotFoundCard({ homeHref, t }: { homeHref: string; t: Dictionary["notFound"] }) {
  return (
    <section className="flex w-full max-w-md flex-col items-center gap-4 rounded-3xl bg-white p-8 text-center shadow-[0_6px_18px_-8px_rgb(74_35_18/0.22)] ring-1 ring-brown-800/5 dark:bg-card dark:text-card-foreground dark:ring-white/10">
      <span className="grid size-18 place-items-center rounded-full bg-brand-100 text-brand-800 dark:bg-white/10 dark:text-brand-200">
        <SearchX className="size-9" aria-hidden />
      </span>
      <h1 className="text-2xl font-black text-brown-800 dark:text-foreground">{t.title}</h1>
      <p className="text-brown-500 dark:text-muted-foreground">{t.body}</p>
      <Link
        href={homeHref}
        className="mt-2 inline-flex items-center gap-2 rounded-xl bg-primary px-4 py-2.5 font-bold text-primary-foreground transition-colors outline-none hover:bg-brand-600 focus-visible:ring-3 focus-visible:ring-ring/60 focus-visible:ring-offset-2"
      >
        <ArrowLeft aria-hidden className="size-4 rtl:rotate-180" />
        {t.home}
      </Link>
    </section>
  );
}
