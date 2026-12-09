"use client";

import { Moon, Sun } from "lucide-react";
import { useTheme } from "next-themes";
import { useSyncExternalStore } from "react";
import { usePublicI18n } from "@/i18n/I18nProvider";
import { cn } from "@/lib/utils";

const noSubscribe = () => () => {};

/** False on the server and during hydration, true once mounted in the browser. */
function useMounted(): boolean {
  return useSyncExternalStore(
    noSubscribe,
    () => true,
    () => false,
  );
}

const BASE =
  "inline-flex size-10 shrink-0 items-center justify-center rounded-xl text-brown-800 transition-colors outline-none hover:bg-brand-50 focus-visible:ring-3 focus-visible:ring-ring/60 dark:text-foreground dark:hover:bg-white/10";

/**
 * Light/dark switch. The theme lives in localStorage (next-themes), unknown on the
 * server, so until mount this renders an empty placeholder of the same size.
 */
export function ThemeToggle({ className }: { className?: string }) {
  const { t } = usePublicI18n();
  const { resolvedTheme, setTheme } = useTheme();
  const mounted = useMounted();

  if (!mounted) return <span aria-hidden className={cn(BASE, className)} />;

  const dark = resolvedTheme === "dark";
  return (
    <button
      type="button"
      onClick={() => setTheme(dark ? "light" : "dark")}
      aria-label={dark ? t.theme.toLight : t.theme.toDark}
      className={cn(BASE, className)}
    >
      {dark ? (
        <Sun aria-hidden className="size-5 text-brand-300" />
      ) : (
        <Moon aria-hidden className="size-5 text-brown-500" />
      )}
    </button>
  );
}
