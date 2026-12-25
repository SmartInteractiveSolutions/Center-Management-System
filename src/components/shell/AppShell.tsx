import type { ReactNode } from "react";
import { db } from "@/db/client";
import type { Locale } from "@/i18n/config";
import { getDictionary, type Dictionary } from "@/i18n/get-dictionary";
import { localName } from "@/i18n/local-name";
import { parseDesktopAppUrl } from "@/lib/desktop-app";
import { can } from "@/lib/permissions";
import { isAllCentersRole } from "@/lib/roles";
import type { Actor } from "@/server/actor";
import { listSwitchableCenters, scopeLabel } from "@/server/scope";
import { getCenterScope } from "@/server/session";
import { visibleNav } from "./nav";
import type { SearchEntry } from "./PageSearch";
import { Sidebar, type BranchArea } from "./Sidebar";
import { TopBar } from "./TopBar";

interface AppShellProps {
  /** Already guarded by the caller (`requireArea("admin")`). */
  actor: Actor;
  locale: Locale;
  children: ReactNode;
}

/**
 * The admin frame. From `lg`: a two-column grid, the sticky 16rem sidebar at
 * inline-start and, beside it, the top bar over `<main>`. Below `lg` the sidebar moves
 * into the top bar's drawer. Not an auth boundary: every page still guards itself.
 */
export async function AppShell({ actor, locale, children }: AppShellProps) {
  const dict = await getDictionary(locale);
  const branch = await loadBranchArea(actor, dict, locale);
  const groups = visibleNav(actor);
  // Read at request time: the shell renders after requireArea() read the session cookie.
  // Only the checked URL and its version reach the client.
  const desktopApp = parseDesktopAppUrl(process.env.DESKTOP_APP_URL);

  const searchEntries: SearchEntry[] = groups.flatMap((g) =>
    g.items.map((i) => ({
      key: i.key,
      label: dict.nav.items[i.key],
      href: i.href,
      soon: i.soon,
      icon: i.icon,
    })),
  );

  const sidebar = (idPrefix: string, inDrawer?: boolean) => (
    <Sidebar
      groups={groups}
      branch={branch}
      dict={dict}
      locale={locale}
      idPrefix={idPrefix}
      inDrawer={inDrawer}
    />
  );

  return (
    <div className="flex min-h-dvh flex-1 flex-col bg-cream text-espresso lg:grid lg:grid-cols-[16rem_minmax(0,1fr)] print:block! print:bg-white dark:bg-background dark:text-foreground">
      <a
        href="#main-content"
        className="sr-only rounded-xl bg-primary px-4 py-2 font-bold text-primary-foreground outline-none focus:not-sr-only focus:fixed focus:start-3 focus:top-3 focus:z-60 focus-visible:ring-3 focus-visible:ring-ring/60"
      >
        {dict.shell.skipToContent}
      </a>

      <aside className="hidden border-e print:hidden! border-brown-800/10 bg-white lg:block dark:border-sidebar-border dark:bg-sidebar">
        <div className="sticky top-0 h-dvh">{sidebar("side")}</div>
      </aside>

      <div className="flex min-w-0 flex-1 flex-col">
        <TopBar
          name={actor.name}
          login={actor.email ?? actor.username}
          desktopApp={desktopApp}
          searchEntries={searchEntries}
          soonLabel={dict.nav.soon}
          canSearchStudents={can(actor, "students.view")}
          drawer={sidebar("drawer", true)}
        />
        <main id="main-content" tabIndex={-1} className="flex min-w-0 flex-1 flex-col outline-none">
          {children}
        </main>
      </div>
    </div>
  );
}

/** The developer's/owner's switcher data, or the branch name for everyone else. */
async function loadBranchArea(actor: Actor, dict: Dictionary, locale: Locale): Promise<BranchArea> {
  if (isAllCentersRole(actor.role)) {
    const [centers, scope] = await Promise.all([
      listSwitchableCenters(db, actor),
      getCenterScope(actor),
    ]);
    return {
      kind: "switcher",
      centers: centers.map((c) => ({ id: c.id, name: localName(c, locale) })),
      value: scope.kind === "all" ? "all" : scope.centerId,
    };
  }
  const name = await scopeLabel(db, await getCenterScope(actor), dict.client.branch.all, locale);
  return { kind: "name", name };
}
