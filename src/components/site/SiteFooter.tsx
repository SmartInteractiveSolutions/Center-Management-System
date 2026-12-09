import Image from "next/image";
import Link from "next/link";
import { localizePath, type Locale } from "@/i18n/config";
import type { Dictionary } from "@/i18n/get-dictionary";
import { cn } from "@/lib/utils";

const LINKS = ["branches", "teachers", "timetable"] as const;

/**
 * The website's footer: the emblem and name, the pages, the sign-in link (the one login
 * everyone uses) and the rights line. Espresso in both themes, a shade deeper in dark.
 */
export function SiteFooter({
  locale,
  t,
}: {
  locale: Locale;
  t: { siteName: string; nav: Dictionary["site"]["nav"]; footer: Dictionary["site"]["footer"] };
}) {
  const link =
    "rounded-md text-[15px] font-bold text-cream/75 underline-offset-[6px] outline-none hover:text-cream hover:underline hover:decoration-brand-500 hover:decoration-2 focus-visible:ring-3 focus-visible:ring-brand-300/70";
  return (
    <footer className="bg-espresso text-cream dark:border-t dark:border-cream/8 dark:bg-[#120A05]">
      <div className="mx-auto flex w-full max-w-[1240px] flex-col gap-8 px-5 pt-12 pb-8 md:flex-row md:items-start md:justify-between">
        <div className="flex items-center gap-3">
          <Image
            src="/brand/saqr-emblem-mono-white.svg"
            alt=""
            width={57}
            height={40}
            className="h-10 w-auto"
          />
          <p className="font-(family-name:--font-aref-ruqaa) text-2xl leading-none font-bold">
            {t.siteName}
          </p>
        </div>
        <nav aria-label={t.footer.nav}>
          <ul className="flex flex-wrap gap-x-6 gap-y-3">
            {LINKS.map((key) => (
              <li key={key}>
                <Link href={localizePath(locale, `/${key}`)} className={link}>
                  {t.nav[key]}
                </Link>
              </li>
            ))}
            <li>
              <Link
                href={localizePath(locale, "/login")}
                className={cn(link, "text-brand-300 hover:text-brand-200")}
              >
                {t.nav.signIn}
              </Link>
            </li>
          </ul>
        </nav>
      </div>
      <div className="mx-auto w-full max-w-[1240px] px-5 pb-8">
        <p className="border-t border-cream/10 pt-6 text-sm text-cream/60">
          <span aria-hidden>© </span>
          {t.footer.rights}
        </p>
      </div>
    </footer>
  );
}
