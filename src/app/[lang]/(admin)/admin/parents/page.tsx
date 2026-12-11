import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { AdminNotFound } from "@/components/AdminNotFound";
import { ParentsPageHeader } from "@/components/parents/ParentHeaders";
import { ParentsList } from "@/components/parents/ParentsList";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { db } from "@/db/client";
import { DEFAULT_LOCALE, isLocale, localizePath } from "@/i18n/config";
import { currentLocale } from "@/i18n/current-locale";
import { getDictionary } from "@/i18n/get-dictionary";
import { can } from "@/lib/permissions";
import { guardPage } from "@/server/guard";
import { listParents } from "@/server/students/parents";

export async function generateMetadata({
  params,
}: Pick<PageProps<"/[lang]/admin/parents">, "params">): Promise<Metadata> {
  const { lang } = await params;
  const dict = await getDictionary(isLocale(lang) ? lang : DEFAULT_LOCALE);
  return { title: dict.meta.titles.parents };
}

/** Parents with search, a "no students" filter and «ولي أمر جديد». The shell is static; the guard and the data sit under Suspense (see layout). */
export default function ParentsPage({ searchParams }: Pick<PageProps<"/[lang]/admin/parents">, "searchParams">) {
  return (
    <div className="mx-auto flex w-full max-w-5xl flex-col gap-6 px-4 py-5 md:px-8 md:py-8">
      <Suspense fallback={<div aria-hidden className="min-h-64" />}>
        <Parents searchParams={searchParams} />
      </Suspense>
    </div>
  );
}

function first(v: string | string[] | undefined): string | undefined {
  const s = Array.isArray(v) ? v[0] : v;
  return typeof s === "string" ? s : undefined;
}

async function Parents({ searchParams }: Pick<PageProps<"/[lang]/admin/parents">, "searchParams">) {
  const guard = await guardPage("parents.view");
  if (!guard) return <AdminNotFound />;
  const { actor, scope } = guard;
  const locale = await currentLocale();
  const s = (await getDictionary(locale)).client.parents;

  const sp = await searchParams;
  const filters = { q: first(sp.q)?.trim().slice(0, 80) ?? "", withoutStudents: first(sp.without) === "1" };
  const filtered = !!(filters.q || filters.withoutStudents);
  const { rows, truncated } = await listParents(db, actor, scope, filters);

  return (
    <section aria-labelledby="parents-heading" className="flex flex-col gap-4">
      <ParentsPageHeader title={s.title} canAdd={can(actor, "parents.add")} canWrite={scope.kind === "one"} />

      <form
        method="get"
        role="search"
        aria-label={s.filtersLabel}
        className="grid gap-3 rounded-xl bg-card p-4 ring-1 ring-foreground/10 sm:grid-cols-[1fr_auto]"
      >
        <div className="flex flex-col gap-1.5 sm:col-span-2">
          <Label htmlFor="parents-q">{s.search}</Label>
          <Input
            id="parents-q"
            name="q"
            defaultValue={filters.q}
            maxLength={80}
            placeholder={s.searchPlaceholder}
            dir="auto"
            autoComplete="off"
          />
        </div>
        <div className="flex items-center gap-2">
          <input
            id="parents-without"
            type="checkbox"
            name="without"
            value="1"
            defaultChecked={filters.withoutStudents}
            className="size-4 accent-primary"
          />
          <Label htmlFor="parents-without" className="font-normal">
            {s.withoutStudents}
          </Label>
        </div>
        <div className="flex gap-2">
          <Button type="submit">{s.applyFilters}</Button>
          {filtered && (
            <Button asChild variant="outline">
              <Link href={localizePath(locale, "/admin/parents")}>{s.clearFilters}</Link>
            </Button>
          )}
        </div>
      </form>

      {rows.length === 0 ? (
        <p className="text-sm text-muted-foreground">{filtered ? s.emptyFiltered : s.empty}</p>
      ) : (
        <ParentsList rows={rows} locale={locale} t={s} showBranch={scope.kind === "all"} truncated={truncated} />
      )}
    </section>
  );
}
