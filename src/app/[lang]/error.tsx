"use client"; // Error boundaries must be Client Components.

import { Button } from "@/components/ui/button";
import { usePublicI18n } from "@/i18n/I18nProvider";

/**
 * Route-level error UI (inside the root layout, so it inherits lang and dir).
 * Never shows the error itself: in production a server error only carries a digest.
 */
export default function ErrorPage({ retry }: { error: unknown; retry: () => void }) {
  const { t } = usePublicI18n();
  return (
    <main
      role="alert"
      className="flex flex-1 flex-col items-center justify-center gap-4 bg-cream p-8 text-center text-espresso dark:bg-background dark:text-foreground"
    >
      <h1 className="text-2xl font-black text-brown-800 dark:text-foreground">{t.error.title}</h1>
      <p className="text-base">{t.error.body}</p>
      <Button type="button" onClick={() => retry()} className="h-10 px-6 text-base font-bold">
        {t.error.retry}
      </Button>
    </main>
  );
}
