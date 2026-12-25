import Image from "next/image";
import Link from "next/link";
import { LanguageSwitch } from "@/components/shell/LanguageSwitch";
import { ThemeToggle } from "@/components/shell/ThemeToggle";
import { localizePath, type Locale } from "@/i18n/config";
import type { Dictionary } from "@/i18n/get-dictionary";
import { cn } from "@/lib/utils";
import { SiteMenu } from "./SiteMenu";
import { SiteNavLinks } from "./SiteNavLinks";

/** The sign-in button: a plain link (the site reads no session), shared by the header and the menu. */
const SIGN_IN_CLASS =
  "inline-flex h-10 shrink-0 items-center justify-center rounded-full bg-brand-500 px-5 text-[15px] font-black text-espresso shadow-[0_8px_22px_rgba(247,148,29,.28)] transition-shadow outline-none hover:shadow-[0_12px_30px_rgba(247,148,29,.42)] focus-visible:ring-3 focus-visible:ring-ring/60 focus-visible:ring-offset-2 focus-visible:ring-offset-cream dark:focus-visible:ring-offset-espresso";

/**
 * The website's header: the emblem and name (home), the pages, the language and theme
 * switches and the sign-in button. Below `md` the pages, the language switch and the
 * sign-in button move into the menu; the theme switch stays in the bar.
 */
export function SiteHeader({
  locale,
  t,
}: {
  locale: Locale;
  t: { siteName: string; nav: Dictionary["site"]["nav"] };
}) {
  const signIn = localizePath(locale, "/login");
  return (
    <header className="sticky top-0 z-30 border-b border-brown-500/12 bg-cream/85 backdrop-blur-md dark:border-cream/8 dark:bg-espresso/85">
      <div className="mx-auto flex h-16 w-full max-w-[1240px] items-center gap-3 px-4 sm:px-5">
        <Link
          href={localizePath(locale, "/")}
          className="flex min-w-0 items-center gap-2.5 rounded-lg outline-none focus-visible:ring-3 focus-visible:ring-ring/60"
        >
          <Image
            src="/brand/saqr-emblem.svg"
            alt=""
            width={46}
            height={32}
            className="h-8 w-auto shrink-0 dark:hidden"
          />
          <Image
            src="/brand/saqr-emblem-mono-white.svg"
            alt=""
            width={46}
            height={32}
            className="hidden h-8 w-auto shrink-0 dark:block"
          />
          {/* The padding keeps this font's tall letters inside the box `truncate` cuts at. */}
          <span className="truncate py-3 font-(family-name:--font-aref-ruqaa) text-[1.35rem] leading-none font-bold text-espresso sm:text-2xl dark:text-cream">
            {t.siteName}
          </span>
        </Link>

        <nav aria-label={t.nav.label} className="ms-auto hidden md:block lg:ms-10 lg:me-auto">
          <SiteNavLinks locale={locale} labels={t.nav} variant="bar" />
        </nav>

        <div className="ms-auto flex shrink-0 items-center gap-1 md:ms-0">
          <div className="hidden md:contents">
            <LanguageSwitch />
          </div>
          <ThemeToggle />
          <Link href={signIn} className={cn(SIGN_IN_CLASS, "ms-2 hidden md:inline-flex")}>
            {t.nav.signIn}
          </Link>
          <SiteMenu label={t.nav.menu}>
            <nav aria-label={t.nav.label}>
              <SiteNavLinks locale={locale} labels={t.nav} variant="menu" />
            </nav>
            <div className="mt-5 flex items-center justify-between gap-3 border-t border-brown-500/15 pt-5 dark:border-cream/10">
              <LanguageSwitch />
              <Link href={signIn} className={SIGN_IN_CLASS}>
                {t.nav.signIn}
              </Link>
            </div>
          </SiteMenu>
        </div>
      </div>
    </header>
  );
}
