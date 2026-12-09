"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { localizePath, type Locale } from "@/i18n/config";
import { cn } from "@/lib/utils";

/** The website's pages, in nav order, with the dictionary key of each one's label. */
const ITEMS = [
  { path: "/", key: "home" },
  { path: "/branches", key: "branches" },
  { path: "/teachers", key: "teachers" },
  { path: "/timetable", key: "timetable" },
] as const;

export type SiteNavLabels = Record<(typeof ITEMS)[number]["key"], string>;

/** Whether `href` is the page shown: home only on itself, a section also on its sub-pages. */
export function isCurrent(pathname: string, href: string, isHome: boolean): boolean {
  if (pathname === href) return true;
  return !isHome && pathname.startsWith(`${href}/`);
}

/**
 * The website's nav links, marking the page shown with `aria-current="page"`. A client
 * component only for `usePathname()`: the layout around it can't know the path. `bar`
 * is the row in the header (from `md`), `menu` the column inside the phone menu.
 */
export function SiteNavLinks({
  locale,
  labels,
  variant,
}: {
  locale: Locale;
  labels: SiteNavLabels;
  variant: "bar" | "menu";
}) {
  const pathname = usePathname();
  return (
    <ul className={variant === "bar" ? "flex items-center gap-1" : "flex flex-col gap-1"}>
      {ITEMS.map((item) => {
        const href = localizePath(locale, item.path);
        const current = isCurrent(pathname, href, item.path === "/");
        return (
          <li key={item.path}>
            <Link
              href={href}
              aria-current={current ? "page" : undefined}
              className={cn(
                "outline-none focus-visible:ring-3 focus-visible:ring-ring/60",
                variant === "bar"
                  ? cn(
                      "relative inline-flex h-10 items-center rounded-lg px-3 text-[15px] font-bold transition-colors",
                      // The page shown: an orange stroke under the label.
                      "after:absolute after:inset-x-3 after:bottom-1 after:h-[3px] after:rounded-full after:bg-brand-500 after:transition-transform after:duration-200 motion-reduce:after:transition-none",
                      current
                        ? "text-espresso after:scale-x-100 dark:text-cream"
                        : "text-brown-800/80 after:scale-x-0 hover:text-espresso hover:after:scale-x-50 dark:text-cream/70 dark:hover:text-cream",
                    )
                  : cn(
                      "flex h-12 items-center rounded-xl border-s-4 px-4 text-lg font-bold transition-colors",
                      current
                        ? "border-brand-500 bg-brand-500/12 text-espresso dark:text-cream"
                        : "border-transparent text-brown-800 hover:bg-brand-500/8 dark:text-cream/80",
                    ),
              )}
            >
              {labels[item.key]}
            </Link>
          </li>
        );
      })}
    </ul>
  );
}
