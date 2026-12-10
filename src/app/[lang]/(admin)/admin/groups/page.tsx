import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { AdminNotFound } from "@/components/AdminNotFound";
import { GroupCard } from "@/components/groups/GroupCard";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { db } from "@/db/client";
import { DEFAULT_LOCALE, isLocale, localizePath } from "@/i18n/config";
import { currentLocale } from "@/i18n/current-locale";
import { getDictionary } from "@/i18n/get-dictionary";
import { localName } from "@/i18n/local-name";
import { can } from "@/lib/permissions";
import { guardPage } from "@/server/guard";
import { groupFormOptions, listGroups } from "@/server/setup/groups";
import { isUuid } from "@/server/scope";
import { groupOccupancy } from "@/server/students/enrollments";

export async function generateMetadata({
  params,
}: Pick<PageProps<"/[lang]/admin/groups">, "params">): Promise<Metadata> {
  const { lang } = await params;
  const dict = await getDictionary(isLocale(lang) ? lang : DEFAULT_LOCALE);
  return { title: dict.meta.titles.groups };
}

/** Groups with filters. The shell is static; the guard and the data sit under Suspense (see layout). */
export default function GroupsPage({ searchParams }: Pick<PageProps<"/[lang]/admin/groups">, "searchParams">) {
  return (
    <div className="mx-auto flex w-full max-w-5xl flex-col gap-6 px-4 py-5 md:px-8 md:py-8">
      <Suspense fallback={<div aria-hidden className="min-h-64" />}>
        <Groups searchParams={searchParams} />
      </Suspense>
    </div>
  );
}

/** The first value of a query parameter, if it is text. */
function first(v: string | string[] | undefined): string | undefined {
  const s = Array.isArray(v) ? v[0] : v;
  return typeof s === "string" ? s : undefined;
}

const selectClass =
  "h-8 w-full min-w-0 rounded-lg border border-input bg-transparent px-2.5 text-base outline-none transition-colors focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 md:text-sm dark:bg-input/30";

async function Groups({ searchParams }: Pick<PageProps<"/[lang]/admin/groups">, "searchParams">) {
  const guard = await guardPage("groups.view");
  if (!guard) return <AdminNotFound />;
  const { actor, scope } = guard;
  const locale = await currentLocale();
  const s = (await getDictionary(locale)).client.groups;

  const sp = await searchParams;
  const pick = (name: string) => {
    const v = first(sp[name]);
    return isUuid(v) ? v : undefined; // anything else is ignored
  };
  const filters = {
    teacherId: pick("teacher"),
    levelId: pick("level"),
    roomId: pick("room"),
    q: first(sp.q)?.slice(0, 80),
    includeInactive: first(sp.inactive) === "1",
  };
  const filtered = !!(filters.teacherId || filters.levelId || filters.roomId || filters.q?.trim() || filters.includeInactive);

  const allBranches = scope.kind === "all";
  // Teacher, level and room pickers belong to one branch; in "all branches" only the search box applies.
  const [groups, options] = await Promise.all([
    listGroups(db, actor, scope, filters),
    scope.kind === "one" ? groupFormOptions(db, actor, scope.centerId) : null,
  ]);
  // Numbers only, so anyone who sees the groups sees how full their rooms are.
  const occupancy = await groupOccupancy(
    db,
    scope,
    groups.map((g) => g.id),
  );

  return (
    <section aria-labelledby="groups-heading" className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 id="groups-heading" className="text-2xl font-black">
          {s.title}
        </h1>
        {can(actor, "groups.add") && (
          <Button asChild>
            <Link href={localizePath(locale, "/admin/groups/new")}>{s.add}</Link>
          </Button>
        )}
      </div>

      <form method="get" role="search" aria-label={s.filtersLabel} className="grid gap-3 rounded-xl bg-card p-4 ring-1 ring-foreground/10 sm:grid-cols-2 lg:grid-cols-4">
        <div className="flex flex-col gap-1.5 sm:col-span-2 lg:col-span-4">
          <Label htmlFor="groups-q">{s.search}</Label>
          <Input id="groups-q" name="q" defaultValue={filters.q ?? ""} maxLength={80} placeholder={s.searchPlaceholder} autoComplete="off" />
        </div>
        {options && (
          <>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="groups-teacher">{s.teacher}</Label>
              <select id="groups-teacher" name="teacher" defaultValue={filters.teacherId ?? ""} className={selectClass}>
                <option value="">{s.allTeachers}</option>
                {options.teachers.map((x) => (
                  <option key={x.id} value={x.id}>
                    {localName(x, locale)}
                  </option>
                ))}
              </select>
            </div>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="groups-level">{s.level}</Label>
              <select id="groups-level" name="level" defaultValue={filters.levelId ?? ""} className={selectClass}>
                <option value="">{s.allLevels}</option>
                {options.levels.map((x) => (
                  <option key={x.id} value={x.id}>
                    {localName(x, locale)}
                  </option>
                ))}
              </select>
            </div>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="groups-room">{s.room}</Label>
              <select id="groups-room" name="room" defaultValue={filters.roomId ?? ""} className={selectClass}>
                <option value="">{s.allRooms}</option>
                {options.rooms.map((x) => (
                  <option key={x.id} value={x.id}>
                    {x.name}
                  </option>
                ))}
              </select>
            </div>
          </>
        )}
        <div className="flex items-end gap-2">
          <input id="groups-inactive" type="checkbox" name="inactive" value="1" defaultChecked={filters.includeInactive} className="size-4 accent-primary" />
          <Label htmlFor="groups-inactive" className="font-normal">
            {s.showInactive}
          </Label>
        </div>
        <div className="flex gap-2 sm:col-span-2 lg:col-span-4">
          <Button type="submit">{s.applyFilters}</Button>
          {filtered && (
            <Button asChild variant="outline">
              <Link href={localizePath(locale, "/admin/groups")}>{s.clearFilters}</Link>
            </Button>
          )}
        </div>
      </form>

      {groups.length === 0 ? (
        <p className="text-sm text-muted-foreground">{filtered ? s.emptyFiltered : s.empty}</p>
      ) : (
        <ul className="grid gap-3 md:grid-cols-2 lg:grid-cols-3">
          {groups.map((g) => (
            <GroupCard key={g.id} group={g} locale={locale} t={s} showBranch={allBranches} occupancy={occupancy.get(g.id)} />
          ))}
        </ul>
      )}
    </section>
  );
}
