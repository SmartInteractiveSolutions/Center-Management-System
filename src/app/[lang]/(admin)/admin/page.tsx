import type { Metadata } from "next";
import { Suspense } from "react";
import { DashboardHome } from "@/components/dashboard/DashboardHome";
import { DEFAULT_LOCALE, isLocale } from "@/i18n/config";
import { currentLocale } from "@/i18n/current-locale";
import { getDictionary } from "@/i18n/get-dictionary";
import { dashboardAccess } from "@/components/dashboard/access";
import { dashboardFigures } from "@/server/dashboard";
import { scopeLabel } from "@/server/scope";
import { db } from "@/db/client";
import { getCenterScope, requireArea } from "@/server/session";
import { scopeHasRooms } from "@/server/setup/rooms";
import { todaySessions } from "@/server/setup/today";
import { dashboardCounts } from "@/server/students/search";

export async function generateMetadata({
  params,
}: Pick<PageProps<"/[lang]/admin">, "params">): Promise<Metadata> {
  const { lang } = await params;
  const dict = await getDictionary(isLocale(lang) ? lang : DEFAULT_LOCALE);
  return { title: dict.nav.items.dashboard };
}

/** Admin home: greeting, the branch in view and honest empty areas. Guards itself (see layout). */
export default function AdminHomePage() {
  return (
    <div className="mx-auto flex w-full max-w-6xl flex-col gap-6 px-4 py-5 md:px-8 md:py-8">
      <Suspense fallback={<HomeFallback />}>
        <Home />
      </Suspense>
    </div>
  );
}

async function Home() {
  const actor = await requireArea("admin");
  const locale = await currentLocale();
  const [scope, dict] = await Promise.all([getCenterScope(actor), getDictionary(locale)]);
  const access = dashboardAccess(actor);
  const [scopeName, sessions, hasRooms, counts, figures] = await Promise.all([
    scopeLabel(db, scope, dict.client.branch.all, locale),
    todaySessions(db, actor, scope),
    scopeHasRooms(db, scope),
    access.showStudents ? dashboardCounts(db, scope) : null,
    dashboardFigures(db, actor, scope),
  ]);
  return (
    <DashboardHome
      name={actor.name}
      scopeName={scopeName}
      dict={dict}
      locale={locale}
      sessions={sessions}
      hasRooms={hasRooms}
      showRooms={access.showRooms}
      showSessions={access.showSessions}
      showPayments={access.showPayments}
      showBranch={scope.kind === "all"}
      studentCount={counts ? counts.students : null}
      figures={figures}
    />
  );
}

/** Plain space while the actor is read; no fake content. */
function HomeFallback() {
  return <div aria-hidden className="min-h-64" />;
}
