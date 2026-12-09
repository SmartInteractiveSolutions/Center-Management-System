"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { localizePath } from "@/i18n/config";
import { useI18n } from "@/i18n/I18nProvider";
import { cn } from "@/lib/utils";
import { NamedIcon } from "./icons";

const HOME = "/admin";

/** `/ar/admin/students` → `/admin/students`; a bare `/ar` → `/`. */
function withoutLocale(pathname: string): string {
  return pathname.replace(/^\/(?:ar|en)(?=\/|$)/, "") || "/";
}

function matches(path: string, href: string): boolean {
  if (href === HOME) return path === HOME;
  return path === href || path.startsWith(`${href}/`);
}

interface SidebarLinkProps {
  /** Path without the locale, e.g. `/admin/rooms`. */
  href: string;
  label: string;
  icon: string;
  /** The "Soon" tag text, or undefined when the page is built. */
  soonLabel?: string;
  /**
   * Other sidebar hrefs nested under this one (e.g. `/admin/payments/collect` under
   * `/admin/payments`); on those pages the deeper item is the active one.
   */
  deeper?: readonly string[];
}

/** A sidebar item; `aria-current="page"` on its own page and (except home) its sub-pages. */
export function SidebarLink({ href, label, icon, soonLabel, deeper = [] }: SidebarLinkProps) {
  const { locale } = useI18n();
  const path = withoutLocale(usePathname());
  const active = matches(path, href) && !deeper.some((d) => matches(path, d));

  return (
    <Link
      href={localizePath(locale, href)}
      aria-current={active ? "page" : undefined}
      className={cn(
        "group flex min-h-10 items-center gap-3 rounded-xl px-3 py-2 text-sm font-semibold transition-colors outline-none focus-visible:ring-3 focus-visible:ring-ring/60 motion-reduce:transition-none",
        active
          ? "bg-primary font-bold text-primary-foreground shadow-sm shadow-brand-700/25"
          : "text-espresso/80 hover:bg-brand-50 hover:text-espresso dark:text-sidebar-foreground/80 dark:hover:bg-sidebar-accent dark:hover:text-sidebar-foreground",
      )}
    >
      <NamedIcon
        name={icon}
        aria-hidden
        className={cn(
          "size-[1.125rem] shrink-0",
          active ? "text-primary-foreground" : "text-brown-500 dark:text-brand-300/85",
        )}
      />
      <span className="min-w-0 flex-1 truncate">{label}</span>
      {soonLabel ? (
        <span
          className={cn(
            "shrink-0 rounded-full px-2 py-0.5 text-[0.7rem] leading-none font-bold",
            active
              ? "bg-espresso/15 text-espresso"
              : "bg-brand-100 text-brown-800 dark:bg-white/10 dark:text-brand-200",
          )}
        >
          {soonLabel}
        </span>
      ) : null}
    </Link>
  );
}
