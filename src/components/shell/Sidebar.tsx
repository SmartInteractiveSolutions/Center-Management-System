import { Building2 } from "lucide-react";
import Image from "next/image";
import Link from "next/link";
import { localizePath, type Locale } from "@/i18n/config";
import type { Dictionary } from "@/i18n/get-dictionary";
import { cn } from "@/lib/utils";
import { BranchSwitcher } from "./BranchSwitcher";
import type { VisibleGroup } from "./nav";
import { SidebarLink } from "./SidebarLink";

/** What sits under the brand: the developer's/owner's switcher, or everyone else's branch name. */
export type BranchArea =
  | { kind: "switcher"; centers: { id: string; name: string }[]; value: string }
  | { kind: "name"; name: string };

interface SidebarProps {
  groups: readonly VisibleGroup[];
  branch: BranchArea;
  dict: Dictionary;
  locale: Locale;
  /** Keeps element ids unique: the sidebar renders in the aside and in the drawer. */
  idPrefix: string;
  /** In the drawer, the brand row leaves room for the close button at inline-end. */
  inDrawer?: boolean;
}

/** The sidebar's content: brand, branch area and the grouped navigation. */
export function Sidebar({
  groups,
  branch,
  dict,
  locale,
  idPrefix,
  inDrawer = false,
}: SidebarProps) {
  const hrefs = groups.flatMap((g) => g.items.map((i) => i.href));
  // Home is active only on itself, so nothing is "deeper" for it.
  const deeperThan = (href: string) =>
    href === "/admin" ? [] : hrefs.filter((h) => h.startsWith(`${href}/`));

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex flex-col gap-4 border-b border-brown-800/10 px-4 pt-5 pb-4 dark:border-sidebar-border">
        <Link
          href={localizePath(locale, "/admin")}
          className={cn(
            "flex items-center gap-3 rounded-xl p-1 outline-none focus-visible:ring-3 focus-visible:ring-ring/60",
            inDrawer && "me-10",
          )}
        >
          <Image
            src="/brand/saqr-emblem.svg"
            alt=""
            width={57}
            height={40}
            className="h-10 w-auto shrink-0 dark:hidden"
          />
          <Image
            src="/brand/saqr-emblem-mono-white.svg"
            alt=""
            width={57}
            height={40}
            className="hidden h-10 w-auto shrink-0 dark:block"
          />
          <span className="min-w-0 text-base leading-tight font-black text-brown-800 dark:text-cream">
            {dict.meta.siteName}
          </span>
        </Link>

        {branch.kind === "switcher" ? (
          <BranchSwitcher centers={branch.centers} value={branch.value} />
        ) : (
          <div className="flex items-center gap-2.5 rounded-xl bg-cream/70 px-3 py-2 ring-1 ring-brown-800/10 dark:bg-white/5 dark:ring-white/10">
            <Building2 aria-hidden className="size-4 shrink-0 text-brown-500 dark:text-brand-300" />
            <div className="flex min-w-0 flex-col">
              <span className="text-xs font-semibold text-brown-500 dark:text-sidebar-foreground/70">
                {dict.shell.branch}
              </span>
              <span className="truncate text-sm font-bold text-espresso dark:text-sidebar-foreground">
                {branch.name}
              </span>
            </div>
          </div>
        )}
      </div>

      <nav
        aria-label={dict.shell.mainNav}
        className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-3 pt-3 pb-6"
      >
        {groups.map((group) => {
          const headingId = `${idPrefix}-nav-${group.key}`;
          const showHeading = group.key !== "main";
          return (
            <div key={group.key} className={cn(showHeading && "mt-5 first:mt-0")}>
              {showHeading ? (
                <p
                  id={headingId}
                  className="px-3 pb-1.5 text-xs font-bold tracking-wide text-brown-500 dark:text-brand-300/90"
                >
                  {dict.nav.groups[group.key]}
                </p>
              ) : null}
              <ul
                aria-labelledby={showHeading ? headingId : undefined}
                className="flex flex-col gap-0.5"
              >
                {group.items.map((item) => (
                  <li key={item.key}>
                    <SidebarLink
                      href={item.href}
                      label={dict.nav.items[item.key]}
                      icon={item.icon}
                      soonLabel={item.soon ? dict.nav.soon : undefined}
                      deeper={deeperThan(item.href)}
                    />
                  </li>
                ))}
              </ul>
            </div>
          );
        })}
      </nav>
    </div>
  );
}
