import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { AdminNotFound } from "@/components/AdminNotFound";
import { selectClass } from "@/components/forms/FormField";
import { NewAccountDialog } from "@/components/staff/NewAccountDialog";
import { StaffList } from "@/components/staff/StaffList";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { db } from "@/db/client";
import { DEFAULT_LOCALE, isLocale, localizePath } from "@/i18n/config";
import { currentLocale } from "@/i18n/current-locale";
import { getDictionary } from "@/i18n/get-dictionary";
import { localName } from "@/i18n/local-name";
import { creatableRoles } from "@/lib/accounts";
import { guardPage } from "@/server/guard";
import { listAccounts, type AccountFilter } from "@/server/accounts";
import { listAssignableSets } from "@/server/permission-sets";
import { scopeCenter } from "@/server/scope";

export async function generateMetadata({
  params,
}: Pick<PageProps<"/[lang]/admin/staff">, "params">): Promise<Metadata> {
  const { lang } = await params;
  const dict = await getDictionary(isLocale(lang) ? lang : DEFAULT_LOCALE);
  return { title: dict.meta.titles.staff };
}

/** Staff accounts with filters. The shell is static; the guard and the data sit under Suspense (see layout). */
export default function StaffPage({ searchParams }: Pick<PageProps<"/[lang]/admin/staff">, "searchParams">) {
  return (
    <div className="mx-auto flex w-full max-w-5xl flex-col gap-6 px-4 py-5 md:px-8 md:py-8">
      <Suspense fallback={<div aria-hidden className="min-h-64" />}>
        <Staff searchParams={searchParams} />
      </Suspense>
    </div>
  );
}

function first(v: string | string[] | undefined): string | undefined {
  const s = Array.isArray(v) ? v[0] : v;
  return typeof s === "string" ? s : undefined;
}

const ROLE_FILTERS = ["owner", "manager", "staff"] as const;
const STATUS_FILTERS = ["active", "inactive"] as const;

async function Staff({ searchParams }: Pick<PageProps<"/[lang]/admin/staff">, "searchParams">) {
  const guard = await guardPage("staff.view");
  if (!guard) return <AdminNotFound />;
  const { actor, scope } = guard;
  const locale = await currentLocale();
  const dict = await getDictionary(locale);
  const s = dict.client.staff;
  const roles = dict.client.roles;

  const sp = await searchParams;
  const roleParam = first(sp.role);
  const statusParam = first(sp.status);
  const filters: AccountFilter = {
    role: ROLE_FILTERS.find((r) => r === roleParam),
    status: STATUS_FILTERS.find((x) => x === statusParam),
    q: first(sp.q)?.slice(0, 80),
  };
  const filtered = !!(filters.role || filters.status || filters.q?.trim());

  const [accounts, center] = await Promise.all([listAccounts(db, actor, scope, filters), scopeCenter(db, scope)]);
  const creatable = creatableRoles(actor);
  // In "all branches" only an owner (no branch) can be created, by the developer or an owner.
  const addRoles = scope.kind === "all" ? creatable.filter((r) => r === "owner") : creatable;
  // The sets this actor may give in the switcher's branch (a branch actor's scope is their own).
  const sets =
    scope.kind === "one" && addRoles.includes("staff") ? await listAssignableSets(db, actor, scope.centerId) : [];

  return (
    <section aria-labelledby="staff-heading" className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 id="staff-heading" className="text-2xl font-black">
          {s.title}
        </h1>
        {creatable.length > 0 && (
          <NewAccountDialog roles={addRoles} sets={sets} branchName={center ? localName(center, locale) : null} />
        )}
      </div>

      <form method="get" role="search" aria-label={s.filtersLabel} className="grid gap-3 rounded-xl bg-card p-4 ring-1 ring-foreground/10 sm:grid-cols-3">
        <div className="flex flex-col gap-1.5 sm:col-span-3">
          <Label htmlFor="staff-q">{s.search}</Label>
          <Input id="staff-q" name="q" defaultValue={filters.q ?? ""} maxLength={80} placeholder={s.searchPlaceholder} autoComplete="off" />
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="staff-role">{s.role}</Label>
          <select id="staff-role" name="role" defaultValue={filters.role ?? ""} className={selectClass}>
            <option value="">{s.allRoles}</option>
            {ROLE_FILTERS.map((r) => (
              <option key={r} value={r}>
                {roles[r]}
              </option>
            ))}
          </select>
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="staff-status">{s.status}</Label>
          <select id="staff-status" name="status" defaultValue={filters.status ?? ""} className={selectClass}>
            <option value="">{s.allStatuses}</option>
            <option value="active">{s.active}</option>
            <option value="inactive">{s.inactive}</option>
          </select>
        </div>
        <div className="flex items-end gap-2">
          <Button type="submit">{s.applyFilters}</Button>
          {filtered && (
            <Button asChild variant="outline">
              <Link href={localizePath(locale, "/admin/staff")}>{s.clearFilters}</Link>
            </Button>
          )}
        </div>
      </form>

      {accounts.length === 0 ? (
        <p className="text-sm text-muted-foreground">{filtered ? s.emptyFiltered : s.empty}</p>
      ) : (
        <StaffList accounts={accounts} locale={locale} s={s} roles={roles} />
      )}
    </section>
  );
}
