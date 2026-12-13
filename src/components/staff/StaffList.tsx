import Link from "next/link";
import { Badge } from "@/components/ui/badge";
import { localizePath, type Locale } from "@/i18n/config";
import type { ClientDictionary } from "@/i18n/get-dictionary";
import { localName } from "@/i18n/local-name";
import type { AccountRow } from "@/server/accounts";

/**
 * The staff list's cards. Each shows the email the account signs in with; a username-made
 * account (no real email yet) shows its username instead, marked as having no email. A
 * manageable account links to its page, where the email can be set.
 */
export function StaffList({
  accounts,
  locale,
  s,
  roles,
}: {
  accounts: AccountRow[];
  locale: Locale;
  s: ClientDictionary["staff"];
  roles: ClientDictionary["roles"];
}) {
  return (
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
              {a.email ? (
                <>
                  <dt className="text-muted-foreground">{s.email}</dt>
                  <dd className="min-w-0 break-all">
                    <bdi dir="ltr">{a.email}</bdi>
                  </dd>
                </>
              ) : (
                <>
                  <dt className="text-muted-foreground">{s.username}</dt>
                  <dd className="flex flex-wrap items-baseline gap-x-2">
                    <bdi dir="ltr">{a.username}</bdi>
                    <span className="text-xs text-muted-foreground">{s.noEmail}</span>
                  </dd>
                </>
              )}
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
          <li
            key={a.id}
            className="rounded-xl bg-card ring-1 ring-foreground/10 transition-colors focus-within:ring-ring/60 hover:bg-muted/40"
          >
            {a.manageable ? (
              <Link
                href={localizePath(locale, `/admin/staff/${a.id}`)}
                className="flex flex-col gap-3 rounded-xl p-4 outline-none"
              >
                {body}
              </Link>
            ) : (
              <div className="flex flex-col gap-3 p-4">{body}</div>
            )}
          </li>
        );
      })}
    </ul>
  );
}
