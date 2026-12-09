import type { Metadata } from "next";
import Image from "next/image";
import Link from "next/link";
import { GlyphField } from "@/components/glyphs/glyph-field";
import { BranchList } from "@/components/site/BranchList";
import { localizePath } from "@/i18n/config";
import { currentLocale } from "@/i18n/current-locale";
import { getDictionary } from "@/i18n/get-dictionary";
import { siteAlternates } from "@/lib/site-url";
import { cn } from "@/lib/utils";
import { getSiteBranches } from "@/server/site/cached";

export async function generateMetadata(): Promise<Metadata> {
  const lang = await currentLocale();
  const dict = await getDictionary(lang);
  return {
    // The title already holds the name, so the root layout's "%s | name" is skipped.
    title: { absolute: dict.meta.titles.home },
    description: dict.meta.descriptions.home,
    alternates: siteAlternates(lang, "/"),
  };
}

// Opaque, so no glyph shows through a button.
const SECONDARY_CTA =
  "inline-flex h-12 items-center justify-center rounded-full border border-brown-500/35 bg-cream px-6 text-base font-bold text-brown-800 transition-colors outline-none hover:border-brown-500 hover:bg-brand-50 focus-visible:ring-3 focus-visible:ring-ring/60 dark:border-[#F9B35A]/35 dark:bg-espresso dark:text-cream dark:hover:border-[#F9B35A] dark:hover:bg-[#2A1A10]";

// A soft halo in the page's colour around the hero's text, so drifting glyphs fade out
// behind the letters instead of crossing them.
const HALO =
  "[text-shadow:0_0_14px_#FFF6EA] dark:[text-shadow:0_0_14px_#1B0F08]";

/** The website's home (`/ar`, `/en`): the name over the floating letters, then the branches. */
export default async function SiteHome() {
  const locale = await currentLocale();
  const [dict, branches] = await Promise.all([getDictionary(locale), getSiteBranches()]);
  const t = dict.site;

  return (
    <>
      <section className="relative isolate overflow-hidden">
        {/* The warm glow, behind the emblem on the end side (above it on phones). */}
        <div
          aria-hidden
          className={cn(
            "pointer-events-none absolute inset-0 -z-10",
            "[--glow-x:50%] [--glow-y:22%] md:[--glow-x:24%] md:[--glow-y:50%] md:ltr:[--glow-x:76%]",
            "bg-[radial-gradient(ellipse_60%_55%_at_var(--glow-x)_var(--glow-y),rgba(247,148,29,.2),transparent_70%),radial-gradient(ellipse_45%_50%_at_10%_90%,rgba(247,148,29,.08),transparent_70%)]",
            "dark:bg-[radial-gradient(ellipse_60%_55%_at_var(--glow-x)_var(--glow-y),rgba(142,74,34,.36),transparent_70%)]",
          )}
        />
        {/* The floating letters: brown on cream, cream on espresso, fading out at the bottom.
            Above the glow, beneath the text and buttons (z-10). */}
        <div
          data-glyph-layer
          aria-hidden
          className="pointer-events-none absolute inset-0 z-0 text-[#6B3A1C] [mask-image:linear-gradient(to_bottom,black_65%,transparent)] dark:text-cream"
        >
          <GlyphField bounds="container" />
        </div>

        <div className="relative z-10 mx-auto grid w-full max-w-[1240px] items-center gap-8 px-5 pt-14 pb-20 md:min-h-[min(78svh,760px)] md:grid-cols-[minmax(0,1.25fr)_minmax(0,1fr)] md:gap-[5vw] md:py-20">
          <div className="flex flex-col items-center text-center md:order-1 md:items-start md:text-start">
            <h1
              className={cn(
                "font-(family-name:--font-aref-ruqaa) text-[clamp(46px,7.4vw,104px)] leading-[1.08] font-bold text-balance text-espresso dark:text-cream",
                HALO,
              )}
            >
              {dict.meta.siteName}
            </h1>
            {/* #BBB1A6 is cream at 70% on espresso, made opaque. */}
            <p
              className={cn(
                "mt-5 max-w-[34ch] text-lg leading-[1.85] text-[#6B4A33] sm:text-xl dark:text-[#BBB1A6]",
                HALO,
              )}
            >
              {t.home.lead}
            </p>
            <div className="mt-9 flex flex-wrap items-center justify-center gap-3 md:justify-start">
              <Link
                href={localizePath(locale, "/login")}
                className="inline-flex h-12 items-center justify-center rounded-full bg-brand-500 px-7 text-base font-black text-espresso shadow-[0_10px_28px_rgba(247,148,29,.3)] transition-shadow outline-none hover:shadow-[0_14px_36px_rgba(247,148,29,.45)] focus-visible:ring-3 focus-visible:ring-ring/60 focus-visible:ring-offset-2 focus-visible:ring-offset-cream dark:focus-visible:ring-offset-espresso"
              >
                {t.nav.signIn}
              </Link>
              <Link href={localizePath(locale, "/teachers")} className={SECONDARY_CTA}>
                {t.home.teachersCta}
              </Link>
              <Link href={localizePath(locale, "/timetable")} className={SECONDARY_CTA}>
                {t.home.timetableCta}
              </Link>
            </div>
          </div>
          <div className="order-first flex justify-center md:order-2">
            <Image
              src="/brand/saqr-emblem.svg"
              alt=""
              width={360}
              height={254}
              preload
              className="h-auto w-[clamp(140px,26vw,360px)] drop-shadow-[0_18px_40px_rgba(142,74,34,.28)] dark:hidden"
            />
            <Image
              src="/brand/saqr-emblem-mono-white.svg"
              alt=""
              width={360}
              height={254}
              loading="eager"
              className="hidden h-auto w-[clamp(140px,26vw,360px)] drop-shadow-[0_18px_48px_rgba(247,148,29,.32)] dark:block"
            />
          </div>
        </div>
      </section>

      <section
        aria-labelledby="home-branches"
        className="mx-auto w-full max-w-[1100px] px-5 pt-6 pb-24"
      >
        <div className="mb-8 flex flex-wrap items-end justify-between gap-x-6 gap-y-3">
          <h2
            id="home-branches"
            className="font-(family-name:--font-aref-ruqaa) text-[clamp(34px,4.4vw,52px)] leading-tight font-bold"
          >
            {t.home.branchesTitle}
          </h2>
          <p className="max-w-[46ch] text-base leading-8 text-[#6B4A33] dark:text-cream/70">
            {t.branches.lead}
          </p>
        </div>
        <BranchList branches={branches} locale={locale} t={t.branches} headingLevel="h3" />
      </section>
    </>
  );
}
