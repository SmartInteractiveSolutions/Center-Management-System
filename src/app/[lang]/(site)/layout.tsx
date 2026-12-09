import type { ReactNode } from "react";
import { SiteFooter } from "@/components/site/SiteFooter";
import { SiteHeader } from "@/components/site/SiteHeader";
import { currentLocale } from "@/i18n/current-locale";
import { getDictionary } from "@/i18n/get-dictionary";
import { arefRuqaa, caveat } from "@/lib/display-fonts";
import { cn } from "@/lib/utils";

/**
 * The public website's frame: the brand's cream (espresso in dark), the display fonts
 * (only the login and these pages load them), the header and the footer. It reads no
 * session, so every page under it can be prerendered and cached.
 */
export default async function SiteLayout({ children }: { children: ReactNode }) {
  const locale = await currentLocale();
  const dict = await getDictionary(locale);
  return (
    <div
      className={cn(
        arefRuqaa.variable,
        caveat.variable,
        "flex flex-1 flex-col bg-cream text-espresso dark:bg-espresso dark:text-cream",
      )}
    >
      <SiteHeader locale={locale} t={{ siteName: dict.meta.siteName, nav: dict.site.nav }} />
      <main className="flex flex-1 flex-col">{children}</main>
      <SiteFooter
        locale={locale}
        t={{ siteName: dict.meta.siteName, nav: dict.site.nav, footer: dict.site.footer }}
      />
    </div>
  );
}
