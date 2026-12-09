"use client";

import { Languages } from "lucide-react";
import { usePathname } from "next/navigation";
import type { FormEvent } from "react";
import { setLocale } from "@/app/actions/locale";
import type { Locale } from "@/i18n/config";
import { usePublicI18n } from "@/i18n/I18nProvider";
import { cn } from "@/lib/utils";

/**
 * Switches to the other language on the same page. A plain form posting to `setLocale`,
 * so it works without JavaScript; with it, the query string is kept too. The query is
 * read from `window.location` at submit time rather than `useSearchParams()`, which under
 * Cache Components would force a Suspense boundary around every page rendering this.
 */
export function LanguageSwitch({ className }: { className?: string }) {
  const { locale, t } = usePublicI18n();
  const pathname = usePathname();
  const other: Locale = locale === "ar" ? "en" : "ar";

  function keepQuery(e: FormEvent<HTMLFormElement>) {
    const field = e.currentTarget.elements.namedItem("path");
    if (field instanceof HTMLInputElement) field.value = `${pathname}${window.location.search}`;
  }

  return (
    <form action={setLocale} onSubmit={keepQuery} className="contents">
      <input type="hidden" name="locale" value={other} />
      <input type="hidden" name="path" value={pathname} />
      <button
        type="submit"
        aria-label={t.language.switch}
        className={cn(
          "inline-flex h-10 shrink-0 items-center gap-1.5 rounded-xl px-2.5 text-sm font-bold text-brown-800 transition-colors outline-none hover:bg-brand-50 focus-visible:ring-3 focus-visible:ring-ring/60 dark:text-foreground dark:hover:bg-white/10",
          className,
        )}
      >
        <Languages
          aria-hidden
          className="size-[1.125rem] shrink-0 text-brown-500 dark:text-brand-300"
        />
        <span lang={other}>{t.language.other}</span>
      </button>
    </form>
  );
}
