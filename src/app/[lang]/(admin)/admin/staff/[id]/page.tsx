import type { Metadata } from "next";
import { ArrowLeft } from "lucide-react";
import Link from "next/link";
import { Suspense } from "react";
import { AdminNotFound } from "@/components/AdminNotFound";
import { AccessTable } from "@/components/permission-sets/AccessTable";
import { AccountEditor } from "@/components/staff/AccountEditor";
import { Badge } from "@/components/ui/badge";
import { db } from "@/db/client";
import { DEFAULT_LOCALE, isLocale, localizePath } from "@/i18n/config";
import { currentLocale } from "@/i18n/current-locale";
import { getDictionary } from "@/i18n/get-dictionary";
import { localName } from "@/i18n/local-name";
import { creatableRoles } from "@/lib/accounts";
import { getAccount } from "@/server/accounts";
import { guardPage, loadOrNull, parseUserId } from "@/server/guard";
import { listAssignableSets } from "@/server/permission-sets";

type Props = PageProps<"/[lang]/admin/staff/[id]">;

export async function generateMetadata({ params }: Pick<Props, "params">): Promise<Metadata> {
  const { lang } = await params;
  const dict = await getDictionary(isLocale(lang) ? lang : DEFAULT_LOCALE);
  return { title: dict.meta.titles.staff };
}

/** One account. The shell is static; the id is read under Suspense (see layout). */
export default function StaffAccountPage({ params }: Pick<Props, "params">) {
  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col gap-6 px-4 py-5 md:px-8 md:py-8">
      <Suspense fallback={<div aria-hidden className="min-h-64" />}>
        <StaffAccount params={params} />
      </Suspense>
    </div>
  );
}

async function StaffAccount({ params }: Pick<Props, "params">) {
  const guard = await guardPage("staff.view");
  if (!guard) return <AdminNotFound />;
  const { actor, scope } = guard;
  const { id } = await params;
  const account = await loadOrNull(() => getAccount(db, actor, scope, parseUserId(id)));
  if (!account) return <AdminNotFound />;

  const locale = await currentLocale();
  const dict = await getDictionary(locale);
  const s = dict.client.staff;
  const roles = dict.client.roles;

  // The sets this actor may give the account, in the account's own branch.
  const sets =
    account.manageable && account.role === "staff" && account.centerId !== null
      ? await listAssignableSets(db, actor, account.centerId)
      : [];
  const roleOptions = (account.role === "manager" || account.role === "staff"
    ? creatableRoles(actor, true).filter((r) => r === "manager" || r === "staff")
    : []);

  return (
    <>
      <Link
        href={localizePath(locale, "/admin/staff")}
        className="inline-flex w-fit items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground"
      >
        <ArrowLeft aria-hidden className="size-4 rtl:rotate-180" />
        {s.back}
      </Link>

      <div className="flex flex-wrap items-center gap-2">
        <h1 className="me-auto text-2xl font-black">
          <bdi>{account.name}</bdi>
        </h1>
        <Badge variant="outline">{roles[account.role]}</Badge>
      </div>

      {account.manageable ? (
        <AccountEditor
          key={`${account.id}:${account.role}`}
          account={{
            id: account.id,
            name: account.name,
            username: account.username,
            email: account.email,
            phone: account.phone,
            role: account.role,
            active: account.active,
            permissionSet: account.permissionSet,
            permissions: account.permissions,
          }}
          roleOptions={roleOptions}
          sets={sets}
        />
      ) : (
        <section className="flex flex-col gap-4 rounded-xl bg-card p-4 ring-1 ring-foreground/10">
          <p className="text-sm text-muted-foreground">{s.readOnlyNote}</p>
          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-sm">
            {account.email ? (
              <>
                <dt className="text-muted-foreground">{s.email}</dt>
                <dd className="min-w-0 break-all">
                  <bdi dir="ltr">{account.email}</bdi>
                </dd>
              </>
            ) : (
              <>
                <dt className="text-muted-foreground">{s.username}</dt>
                <dd className="flex flex-wrap items-baseline gap-x-2">
                  <bdi dir="ltr">{account.username}</bdi>
                  <span className="text-xs text-muted-foreground">{s.noEmail}</span>
                </dd>
              </>
            )}
            <dt className="text-muted-foreground">{s.role}</dt>
            <dd>{roles[account.role]}</dd>
            <dt className="text-muted-foreground">{s.branch}</dt>
            <dd>
              {account.centerName ? (
                <bdi>{localName({ name: account.centerName, nameEn: account.centerNameEn }, locale)}</bdi>
              ) : (
                s.allBranches
              )}
            </dd>
            {account.phone && (
              <>
                <dt className="text-muted-foreground">{s.phone}</dt>
                <dd dir="ltr" className="text-start">
                  {account.phone}
                </dd>
              </>
            )}
            <dt className="text-muted-foreground">{s.status}</dt>
            <dd>{account.active ? s.active : s.inactive}</dd>
            {account.role === "staff" && (
              <>
                <dt className="text-muted-foreground">{s.set}</dt>
                <dd>{account.permissionSet ? <bdi>{localName(account.permissionSet, locale)}</bdi> : s.noSet}</dd>
              </>
            )}
          </dl>
          {account.role === "staff" && account.permissionSet && (
            <section aria-labelledby="account-set-grants" className="grid gap-2">
              <h2 id="account-set-grants" className="text-sm font-medium">
                {s.setGrants}
              </h2>
              <AccessTable readOnly value={account.permissions} />
            </section>
          )}
        </section>
      )}
    </>
  );
}
