import { localizePath, type Locale } from "@/i18n/config";
import type { Dictionary } from "@/i18n/get-dictionary";
import { NotFoundCard } from "./NotFoundCard";

/**
 * The not-found page, in the page's language. Rendered directly by `[...rest]` (so an
 * unknown path ships server-rendered HTML) and by `[lang]/not-found.tsx` (for every
 * other `notFound()`), so both look the same.
 */
export function NotFoundView({ locale, t }: { locale: Locale; t: Dictionary["notFound"] }) {
  return (
    <main className="flex flex-1 items-center justify-center bg-cream px-4 py-12 dark:bg-background">
      <NotFoundCard homeHref={localizePath(locale, "/")} t={t} />
    </main>
  );
}
