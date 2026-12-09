import type { Metadata } from "next";
import Image from "next/image";
import Link from "next/link";
import { redirect } from "next/navigation";
import { Suspense } from "react";
import { GlyphField } from "@/components/glyphs/glyph-field";
import { LanguageSwitch } from "@/components/shell/LanguageSwitch";
import { ThemeToggle } from "@/components/shell/ThemeToggle";
import { DEFAULT_LOCALE, isLocale, localizePath } from "@/i18n/config";
import { currentLocale } from "@/i18n/current-locale";
import { getDictionary } from "@/i18n/get-dictionary";
import { arefRuqaa, caveat } from "@/lib/display-fonts";
import { landingFor } from "@/lib/roles";
import { cn } from "@/lib/utils";
import { getActor } from "@/server/session";
import { LoginForm } from "./login-form";

// The root layout's title template appends the site name.
export async function generateMetadata({
  params,
}: Pick<PageProps<"/[lang]/login">, "params">): Promise<Metadata> {
  const { lang } = await params;
  const dict = await getDictionary(isLocale(lang) ? lang : DEFAULT_LOCALE);
  return { title: dict.meta.titles.login };
}

export default async function LoginPage() {
  const lang = await currentLocale();
  const dict = await getDictionary(lang);

  return (
    <main
      className={cn(
        arefRuqaa.variable,
        caveat.variable,
        "relative isolate flex flex-1 flex-col bg-cream text-espresso dark:bg-espresso dark:text-cream",
      )}
    >
      {/* The warm glow behind everything. */}
      <div
        aria-hidden
        className={cn(
          "pointer-events-none fixed inset-0 -z-10",
          // Light: the main glow sits behind the name, on the start side.
          "[--glow-a:70%] [--glow-b:15%] ltr:[--glow-a:30%] ltr:[--glow-b:85%]",
          "bg-[radial-gradient(ellipse_55%_60%_at_var(--glow-a)_45%,rgba(247,148,29,.16),transparent_70%),radial-gradient(ellipse_40%_50%_at_var(--glow-b)_80%,rgba(247,148,29,.10),transparent_70%)]",
          "dark:bg-[radial-gradient(ellipse_60%_50%_at_50%_45%,rgba(142,74,34,.28),transparent_70%)]",
        )}
      />
      {/* The floating letters (the glyph field): brown on cream, cream on espresso. */}
      <div
        data-glyph-layer
        aria-hidden
        className="pointer-events-none fixed inset-0 text-[#6B3A1C] dark:text-cream"
      >
        <GlyphField />
      </div>

      {/* Reads the session, so it sits behind its own boundary; the rest stays static. */}
      <Suspense fallback={null}>
        <RedirectIfSignedIn />
      </Suspense>

      <div className="fixed end-6 top-[22px] z-[6]">
        <ThemeToggle className="rounded-full border border-brown-500/30 text-brown-500 hover:bg-brand-500/12 dark:border-[#F9B35A]/35 dark:text-[#F9B35A] dark:hover:bg-brand-500/12" />
      </div>

      <div className="relative z-[4] mx-auto grid min-h-dvh w-full max-w-[1240px] place-items-center gap-5 px-5 pt-[70px] pb-[90px] md:grid-cols-[1.1fr_minmax(380px,440px)] md:items-center md:justify-items-stretch md:gap-[6vw]">
        <section className="flex flex-col items-center text-center md:items-start md:text-start">
          <Image
            src="/brand/saqr-emblem.svg"
            alt=""
            width={230}
            height={162}
            preload
            className="h-auto w-[clamp(150px,16vw,230px)] drop-shadow-[0_12px_30px_rgba(142,74,34,.25)] dark:hidden"
          />
          <Image
            src="/brand/saqr-emblem-mono-white.svg"
            alt=""
            width={230}
            height={162}
            loading="eager"
            className="hidden h-auto w-[clamp(150px,16vw,230px)] drop-shadow-[0_14px_40px_rgba(247,148,29,.3)] dark:block"
          />
          <p className="mt-[18px] mb-2.5 font-(family-name:--font-aref-ruqaa) text-[clamp(42px,4.6vw,72px)] leading-[1.1] font-bold text-espresso dark:text-cream">
            {dict.meta.siteName}
          </p>
          <p className="max-w-[30ch] text-lg leading-[1.8] text-[#6B4A33] dark:text-cream/60">
            {dict.login.tagline}
          </p>
        </section>

        <div className="flex w-full flex-col items-center md:items-stretch">
          <LoginForm>
            <div className="absolute end-4 top-4">
              <LanguageSwitch />
            </div>
            <h1 className="mb-1 text-[26px] font-black">{dict.login.title}</h1>
            <p className="mb-[22px] text-[14.5px] leading-[1.75] text-[#7A6450] dark:text-cream/60">
              {dict.login.subtitle}
            </p>
          </LoginForm>
          {/* The way to the public website, quiet like the other secondary links here. */}
          <Link
            href={localizePath(lang, "/")}
            className="mt-4 w-fit self-center rounded-md text-sm font-bold text-brown-500 underline underline-offset-4 outline-none focus-visible:ring-3 focus-visible:ring-ring/60 dark:text-[#F9B35A]"
          >
            {dict.login.siteLink}
          </Link>
        </div>
      </div>
    </main>
  );
}

/**
 * Someone who can already get in goes to their home, in their saved language (the
 * same place a sign-in sends them, so this and the form's own navigation agree when
 * the sign-in's cookies re-render this page). A user with a live session who is
 * locked out (banned, inactive center) has no actor, so they see the form instead of
 * looping between /login and the area guards.
 */
async function RedirectIfSignedIn() {
  const actor = await getActor();
  if (actor) redirect(localizePath(actor.locale, landingFor(actor)));
  return null;
}
