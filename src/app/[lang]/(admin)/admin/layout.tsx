import { Suspense, type ReactNode } from "react";
import { AppShell } from "@/components/shell/AppShell";
import { I18nProvider } from "@/i18n/I18nProvider";
import { currentLocale } from "@/i18n/current-locale";
import { getDictionary } from "@/i18n/get-dictionary";
import { requireArea } from "@/server/session";

/**
 * Admin area (developer, owner, manager, staff) inside the app shell.
 *
 * This layout is not a security boundary for anything below it: under partial
 * prerendering the layout and its pages render in parallel, and layouts don't
 * re-render on every navigation. The shell reads the actor for its own content only;
 * every admin page and server action must guard itself (requireArea / getActor +
 * permission checks).
 *
 * The root layout provides only the public client strings; the frame nests the full
 * client dictionary for the admin's components (`useI18n()`). It sits after the area
 * guard, so a visitor turned away never receives the admin's vocabulary.
 */
export default function AdminLayout({ children }: LayoutProps<"/[lang]/admin">) {
  return (
    <Suspense fallback={<ShellSkeleton />}>
      <AdminFrame>{children}</AdminFrame>
    </Suspense>
  );
}

async function AdminFrame({ children }: { children: ReactNode }) {
  const actor = await requireArea("admin");
  const locale = await currentLocale();
  const dict = await getDictionary(locale);
  return (
    <I18nProvider locale={locale} t={dict.client}>
      <AppShell actor={actor} locale={locale}>
        {children}
      </AppShell>
    </I18nProvider>
  );
}

/** The frame's outline while the signed-in user is read: sidebar (≥ lg) and top bar. */
function ShellSkeleton() {
  return (
    <div
      aria-hidden
      className="flex min-h-dvh flex-1 flex-col bg-cream lg:grid lg:grid-cols-[16rem_minmax(0,1fr)] dark:bg-background"
    >
      <div className="hidden border-e border-brown-800/10 bg-white lg:block dark:border-sidebar-border dark:bg-sidebar" />
      <div className="flex flex-col">
        <div className="h-16 border-b border-brown-800/10 bg-white/85 dark:border-border dark:bg-background/85" />
      </div>
    </div>
  );
}
