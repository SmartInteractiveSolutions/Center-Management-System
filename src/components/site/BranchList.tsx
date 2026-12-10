import { ExternalLink, MapPin } from "lucide-react";
import type { Locale } from "@/i18n/config";
import type { Dictionary } from "@/i18n/get-dictionary";
import { localName } from "@/i18n/local-name";
import { isMapUrl } from "@/lib/map-url";

/**
 * The fields of a branch this list reads. `SiteBranch` (from `@/server/site/types`) fits
 * it; the shape is spelled out here because components under `site/` import nothing
 * from `@/server`, and so that nothing else on a row can ever reach the page.
 */
export type BranchListItem = {
  id: string;
  name: string;
  nameEn: string | null;
  address: string | null;
  addressEn: string | null;
  mapUrl: string | null;
};

/** In English the trimmed `addressEn` when filled, otherwise the Arabic `address`. */
export function localAddress(b: Pick<BranchListItem, "address" | "addressEn">, locale: Locale): string | null {
  if (locale === "en") {
    const en = b.addressEn?.trim();
    if (en) return en;
  }
  return b.address?.trim() || null;
}

/**
 * The public list of branches: each one's name, its address and, when the stored link
 * is a Google Maps https URL, a link to the map. Presentation only: the rows come from
 * the page, and only the fields named here are ever read from them.
 */
export function BranchList({
  branches,
  locale,
  t,
  headingLevel = "h2",
}: {
  branches: BranchListItem[];
  locale: Locale;
  t: Dictionary["site"]["branches"];
  /** The level of each branch's name: `h2` under the page's `h1`, `h3` inside a section. */
  headingLevel?: "h2" | "h3";
}) {
  if (branches.length === 0) {
    return (
      <p className="rounded-2xl border border-dashed border-brown-500/30 px-6 py-10 text-center text-base leading-8 text-[#6B4A33] dark:border-cream/20 dark:text-cream/70">
        {t.empty}
      </p>
    );
  }

  const Heading = headingLevel;
  return (
    <ul className="border-t border-brown-500/20 dark:border-cream/15">
      {branches.map((b) => {
        const nameId = `branch-${b.id}-name`;
        const address = localAddress(b, locale);
        const mapUrl = b.mapUrl && isMapUrl(b.mapUrl) ? b.mapUrl.trim() : null;
        return (
          <li
            key={b.id}
            className="grid gap-x-8 gap-y-3 border-b border-brown-500/20 py-7 md:grid-cols-[minmax(0,18rem)_minmax(0,1fr)_auto] md:items-baseline dark:border-cream/15"
          >
            {/* dir="auto" on an inline span: the name's own direction is kept, while the
                heading stays aligned with the page (an Arabic name on the English page
                still starts on the left). */}
            <Heading
              id={nameId}
              className="font-(family-name:--font-aref-ruqaa) text-[1.75rem] leading-tight font-bold text-espresso dark:text-cream"
            >
              <span dir="auto">{localName(b, locale)}</span>
            </Heading>
            <p className="flex items-start gap-2.5 text-base leading-7 text-[#6B4A33] dark:text-cream/75">
              <MapPin aria-hidden className="mt-1.5 size-4 shrink-0 text-brand-500" />
              {address ? <span dir="auto">{address}</span> : <span>{t.noAddress}</span>}
            </p>
            {mapUrl ? (
              <a
                href={mapUrl}
                target="_blank"
                rel="noopener noreferrer"
                aria-describedby={nameId}
                className="inline-flex w-fit items-center gap-2 rounded-md text-sm font-bold text-brown-500 underline decoration-brand-500 decoration-2 underline-offset-[6px] outline-none hover:decoration-brown-500 focus-visible:ring-3 focus-visible:ring-ring/60 dark:text-brand-300 dark:hover:decoration-brand-300"
              >
                {t.map}
                <ExternalLink aria-hidden className="size-4 shrink-0 rtl:-scale-x-100" />
              </a>
            ) : null}
          </li>
        );
      })}
    </ul>
  );
}
