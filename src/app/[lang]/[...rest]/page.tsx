import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { NotFoundView } from "@/components/NotFoundView";
import { currentLocale } from "@/i18n/current-locale";
import { getDictionary } from "@/i18n/get-dictionary";

// The language comes from the root param (known at build time), never from `params`:
// awaiting `params` would read the unknown `rest` segment and block the prerender.
export async function generateMetadata(): Promise<Metadata> {
  const dict = await getDictionary(await currentLocale());
  // Next also injects noindex for the 404; this keeps it even if that ever changes.
  return { title: dict.notFound.title, robots: { index: false } };
}

/**
 * Any unknown path under a locale. It renders the not-found view itself instead of
 * throwing `notFound()` at the top: under Cache Components that throw aborts the
 * server-rendered shell, leaving Next's empty error document with no `lang` or `dir`.
 * Rendered directly, the root layout's `<html lang dir>` and the message ship in the
 * HTML, readable without JavaScript.
 *
 * `NotFoundSignal` then throws `notFound()` inside its own `<Suspense>`, which keeps the
 * content outside the boundary and still sets the HTTP status to 404 (checked on
 * `next start`). After hydration, `[lang]/not-found.tsx` takes over with the same view.
 */
export default async function UnknownPage() {
  const locale = await currentLocale();
  const dict = await getDictionary(locale);
  return (
    <>
      <NotFoundView locale={locale} t={dict.notFound} />
      <Suspense fallback={null}>
        <NotFoundSignal />
      </Suspense>
    </>
  );
}

/** Renders nothing; only marks the response as a 404. */
function NotFoundSignal(): never {
  notFound();
}
