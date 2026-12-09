import Image from "next/image";
import { LogoutButton } from "@/components/logout-button";
import { ThemeToggle } from "@/components/shell/ThemeToggle";
import type { Locale } from "@/i18n/config";
import type { Dictionary } from "@/i18n/get-dictionary";
import { interpolate } from "@/i18n/interpolate";

/**
 * The student and parent pages until their dashboards are built: a greeting and a
 * sign-out button, centered and outside the admin shell.
 */
export function AreaPlaceholder({
  dict,
  locale,
  name,
}: {
  dict: Dictionary;
  locale: Locale;
  name: string;
}) {
  return (
    <div
      lang={locale}
      className="relative flex flex-1 flex-col items-center justify-center gap-6 bg-cream p-8 text-center text-espresso dark:bg-background dark:text-foreground"
    >
      <div className="absolute end-4 top-4">
        <ThemeToggle />
      </div>
      <Image
        src="/brand/saqr-emblem.svg"
        alt=""
        width={96}
        height={96}
        preload
        className="dark:hidden"
      />
      <Image
        src="/brand/saqr-emblem-mono-white.svg"
        alt=""
        width={96}
        height={96}
        className="hidden dark:block"
      />
      <div className="flex flex-col items-center gap-3">
        <h1 className="text-3xl font-black text-brown-800 dark:text-foreground">
          {interpolate(dict.placeholder.title, { name })}
        </h1>
        <p className="text-lg text-brown-500 dark:text-muted-foreground">
          {dict.placeholder.body}
        </p>
        <div className="mt-3">
          <LogoutButton label={dict.placeholder.logout} />
        </div>
      </div>
    </div>
  );
}
