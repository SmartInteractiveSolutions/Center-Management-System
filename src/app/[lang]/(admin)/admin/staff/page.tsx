import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { AdminNotFound } from "@/components/AdminNotFound";
import { selectClass } from "@/components/forms/FormField";
import { NewAccountDialog } from "@/components/staff/NewAccountDialog";
import { Badge } from "@/components/ui/badge";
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
import { listAccounts, ownerExists, type AccountFilter } from "@/server/accounts";
import { listAssignableSets } from "@/server/permission-sets";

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

  const [accounts, hasOwner] = await Promise.all([
    listAccounts(db, actor, scope, filters),
    ownerExists(db),
  ]);
  const creatable = creatableRoles(actor, hasOwner);
  // In "all branches" only the owner (no branch) can be created, and only by the developer.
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
        {creatable.length > 0 && <NewAccountDialog roles={addRoles} sets={sets} />}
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
        <ul aria-label={s.listLabel} className="grid gap-3 md:grid-cols-2">
          {accounts.map((a) => {
            const body = (
              <>
                <div className="flex flex-wrap items-center gap-1.5">
                  <h2 className="me-auto text-lg font-bold">
                    <bdi>{a.name}</bdi>
                  </h2>
                  <Badge variant={a.active ? "default" : "secondary"}>{a.active ? s.active : s.inactive}</Badge>
                </div>
                <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-sm">
                  <dt className="text-muted-foreground">{s.username}</dt>
                  <dd dir="ltr" className="text-start">
                    {a.username}
                  </dd>
                  <dt className="text-muted-foreground">{s.role}</dt>
                  <dd>{roles[a.role]}</dd>
                  <dt className="text-muted-foreground">{s.branch}</dt>
                  <dd>
                    {a.centerName ? (
                      <bdi>{localName({ name: a.centerName, nameEn: a.centerNameEn }, locale)}</bdi>
                    ) : (
                      s.allBranches
                    )}
                  </dd>
                  {a.role === "staff" && (
                    <>
                      <dt className="text-muted-foreground">{s.set}</dt>
                      <dd className={a.permissionSet ? undefined : "text-muted-foreground"}>
                        {a.permissionSet ? <bdi>{localName(a.permissionSet, locale)}</bdi> : s.noSet}
                      </dd>
                    </>
                  )}
                </dl>
              </>
            );
            return (
              <li key={a.id} className="rounded-xl bg-card ring-1 ring-foreground/10 transition-colors focus-within:ring-ring/60 hover:bg-muted/40">
                {a.manageable ? (
                  <Link href={localizePath(locale, `/admin/staff/${a.id}`)} className="flex flex-col gap-3 rounded-xl p-4 outline-none">
                    {body}
                  </Link>
                ) : (
                  <div className="flex flex-col gap-3 p-4">{body}</div>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
