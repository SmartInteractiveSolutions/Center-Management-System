import { Phone } from "lucide-react";
import Image from "next/image";
import { localAddress, type BranchListItem } from "@/components/site/BranchList";
import { SocialIcon, type SocialIconKind } from "@/components/site/SocialIcon";
import type { Locale } from "@/i18n/config";
import type { Dictionary } from "@/i18n/get-dictionary";
import { interpolate } from "@/i18n/interpolate";
import { localName } from "@/i18n/local-name";

/** The fields of a link this view reads (`SocialLink` from `@/server/site/social-links` fits it). */
export type LinkItem = { id: string; label: string; url: string; kind: SocialIconKind };

/** A branch with its phones (`SiteBranch` fits it). */
export type LinksBranch = Pick<BranchListItem, "id" | "name" | "nameEn" | "address" | "addressEn"> & {
  phones: string | null;
};

/** The Arabic-Indic digits U+0660..U+0669, as code points (no Arabic text in code). */
const ARABIC_INDIC_ZERO = 0x0660;

/**
 * The numbers in a branch's free-text phones field (split on a comma, an Arabic comma or semicolon, `;`, `/`, `|`,
 * a line break or a spaced dash), each with its text as typed and a `tel:` target of digits
 * and a leading `+`.
 */
export function branchPhones(raw: string | null): { text: string; href: string }[] {
  if (!raw) return [];
  const out: { text: string; href: string }[] = [];
  for (const part of raw.split(/[,\u060C;\u061B/|\n]+|\s-\s/)) {
    const text = part.trim();
    const latin = text.replace(/[\u0660-\u0669]/g, (d) => String(d.charCodeAt(0) - ARABIC_INDIC_ZERO));
    const digits = latin.replace(/\D/g, "");
    if (digits.length < 5) continue;
    out.push({ text, href: `tel:${latin.trimStart().startsWith("+") ? "+" : ""}${digits}` });
  }
  return out;
}

/** The page's top: the emblem, the centre's name (the page's `h1`) and a short line. Static. */
export function LinksHeader({ siteName, lead }: { siteName: string; lead: string }) {
  return (
    <header className="mb-10 flex flex-col items-center gap-3 text-center">
      <Image src="/brand/saqr-emblem.svg" alt="" width={86} height={60} priority className="h-14 w-auto dark:hidden" />
      <Image
        src="/brand/saqr-emblem-mono-white.svg"
        alt=""
        width={86}
        height={60}
        priority
        className="hidden h-14 w-auto dark:block"
      />
      <h1 className="font-(family-name:--font-aref-ruqaa) text-[clamp(36px,9vw,52px)] leading-[1.15] font-bold">
        {siteName}
      </h1>
      <p className="max-w-[32ch] text-lg leading-8 text-[#6B4A33] dark:text-cream/70">{lead}</p>
    </header>
  );
}

/**
 * The page's body: one full-width button per link, then each active branch with its phones
 * and address. Presentation only. Labels and names are the owner's text, shown as written
 * inside `<bdi>`; the address of a link is only its `href`.
 */
export function LinksView({
  links,
  branches,
  locale,
  t,
}: {
  links: LinkItem[];
  branches: LinksBranch[];
  locale: Locale;
  t: Dictionary["site"]["links"];
}) {
  return (
    <>
      {links.length === 0 ? (
        <p className="rounded-2xl border border-dashed border-brown-500/30 px-6 py-10 text-center text-base leading-8 text-[#6B4A33] dark:border-cream/20 dark:text-cream/70">
          {t.empty}
        </p>
      ) : (
        <ul aria-label={t.list} className="flex flex-col gap-3">
          {links.map((link) => (
            <li key={link.id}>
              <a
                href={link.url}
                target="_blank"
                rel="noopener"
                className="flex min-h-14 w-full items-center gap-4 rounded-2xl bg-white px-5 py-3 text-lg font-bold text-espresso shadow-[0_6px_18px_rgba(60,30,10,.1)] ring-1 ring-brown-500/15 outline-none transition-shadow hover:shadow-[0_10px_26px_rgba(60,30,10,.16)] focus-visible:ring-3 focus-visible:ring-ring/60"
              >
                <SocialIcon kind={link.kind} className="size-7 shrink-0 text-brown-500" />
                <span className="min-w-0 flex-1">
                  <bdi>{link.label}</bdi>
                </span>
              </a>
            </li>
          ))}
        </ul>
      )}

      {branches.length > 0 && (
        <section aria-labelledby="links-branches" className="mt-12">
          <h2
            id="links-branches"
            className="mb-4 font-(family-name:--font-aref-ruqaa) text-3xl leading-tight font-bold"
          >
            {t.branches}
          </h2>
          <ul className="flex flex-col gap-4">
            {branches.map((b) => {
              const phones = branchPhones(b.phones);
              const address = localAddress(b, locale);
              return (
                <li
                  key={b.id}
                  className="rounded-2xl border border-brown-500/20 px-5 py-4 dark:border-cream/15"
                >
                  <h3 className="text-xl font-black">
                    <bdi>{localName(b, locale)}</bdi>
                  </h3>
                  {phones.length > 0 && (
                    <ul className="mt-2 flex flex-col gap-1">
                      {phones.map((p) => (
                        <li key={p.href + p.text}>
                          <a
                            href={p.href}
                            aria-label={interpolate(t.call, { phone: p.text })}
                            className="inline-flex items-center gap-2 rounded-md text-base font-bold text-brown-500 underline decoration-brand-500 decoration-2 underline-offset-[6px] outline-none focus-visible:ring-3 focus-visible:ring-ring/60 dark:text-brand-300"
                          >
                            <Phone aria-hidden className="size-4 shrink-0" />
                            <bdi dir="ltr">{p.text}</bdi>
                          </a>
                        </li>
                      ))}
                    </ul>
                  )}
                  {address && (
                    <p className="mt-2 text-base leading-7 text-[#6B4A33] dark:text-cream/75">
                      <bdi>{address}</bdi>
                    </p>
                  )}
                  {phones.length === 0 && !address && (
                    <p className="mt-2 text-sm text-[#6B4A33] dark:text-cream/70">{t.noContact}</p>
                  )}
                </li>
              );
            })}
          </ul>
        </section>
      )}
    </>
  );
}
