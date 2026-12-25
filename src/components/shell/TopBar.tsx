import type { ReactNode } from "react";
import type { DesktopApp } from "@/lib/desktop-app";
import { LanguageSwitch } from "./LanguageSwitch";
import { MobileDrawer } from "./MobileDrawer";
import { PageSearch, type SearchEntry } from "./PageSearch";
import { ThemeToggle } from "./ThemeToggle";
import { UserMenu } from "./UserMenu";

interface TopBarProps {
  name: string;
  /** What the user signs in with: their email, or their username when they have none. */
  login: string;
  /** The Windows installer for the account menu (checked on the server), or null. */
  desktopApp: DesktopApp | null;
  /** The flattened sidebar entries, labels already in the page's language. */
  searchEntries: readonly SearchEntry[];
  soonLabel: string;
  /** The actor holds `students.view`: Ctrl+K also searches students. */
  canSearchStudents: boolean;
  /** The sidebar content for the mobile drawer. */
  drawer: ReactNode;
}

/** Drawer button (mobile), page search, then language, theme and the account menu. */
export function TopBar({ name, login, desktopApp, searchEntries, soonLabel, canSearchStudents, drawer }: TopBarProps) {
  return (
    <header className="sticky top-0 z-30 border-b print:hidden border-brown-800/10 bg-white/85 backdrop-blur-md dark:border-border dark:bg-background/85">
      <div className="flex h-16 items-center gap-1.5 px-3 sm:gap-2 sm:px-5 lg:px-8">
        <MobileDrawer>{drawer}</MobileDrawer>
        <PageSearch entries={searchEntries} soonLabel={soonLabel} canSearchStudents={canSearchStudents} />
        <div aria-hidden className="hidden flex-1 sm:block" />
        <LanguageSwitch />
        <ThemeToggle />
        <UserMenu name={name} login={login} desktopApp={desktopApp} />
      </div>
    </header>
  );
}
