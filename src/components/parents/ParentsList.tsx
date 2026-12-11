import Link from "next/link";
import { Badge } from "@/components/ui/badge";
import { localizePath, type Locale } from "@/i18n/config";
import { formatNumber } from "@/i18n/format";
import type { ClientDictionary } from "@/i18n/get-dictionary";
import { interpolate } from "@/i18n/interpolate";
import { localName } from "@/i18n/local-name";
import type { ParentRow } from "@/server/students/parents";

/**
 * The parents list: name, phones and how many students each family has here; each opens its
 * page. `truncated`: more matched than are shown, so a line under the list says to narrow it.
 */
export function ParentsList({
  rows,
  locale,
  t,
  showBranch,
  truncated = false,
}: {
  rows: ParentRow[];
  locale: Locale;
  t: ClientDictionary["parents"];
  showBranch: boolean;
  truncated?: boolean;
}) {
  return (
    <>
      <ul aria-label={t.listLabel} className="grid gap-3 md:grid-cols-2 lg:grid-cols-3">
        {rows.map((p) => (
          <li
            key={p.id}
            className="rounded-xl bg-card ring-1 ring-foreground/10 transition-colors focus-within:ring-ring/60 hover:bg-muted/40"
          >
            <Link href={localizePath(locale, `/admin/parents/${p.id}`)} className="flex flex-col gap-3 rounded-xl p-4 outline-none">
              <div className="flex flex-wrap items-center gap-1.5">
                <h2 className="me-auto text-lg font-bold">
                  <bdi>{p.name}</bdi>
                </h2>
                {showBranch && (
                  <Badge variant="outline">
                    <bdi>{localName({ name: p.centerName, nameEn: p.centerNameEn }, locale)}</bdi>
                  </Badge>
                )}
                <Badge variant={p.studentCount > 0 ? "secondary" : "outline"}>
                  {p.studentCount > 0 ? interpolate(t.studentCount, { count: formatNumber(p.studentCount, locale) }) : t.noStudents}
                </Badge>
              </div>
              <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-sm">
                <dt className="text-muted-foreground">{t.phone}</dt>
                <dd>
                  <bdi dir="ltr">{p.phone}</bdi>
                </dd>
                {p.phone2 && (
                  <>
                    <dt className="text-muted-foreground">{t.phone2}</dt>
                    <dd>
                      <bdi dir="ltr">{p.phone2}</bdi>
                    </dd>
                  </>
                )}
              </dl>
            </Link>
          </li>
        ))}
      </ul>
      {truncated && (
        <p role="status" className="text-sm text-muted-foreground">
          {interpolate(t.truncated, { count: formatNumber(rows.length, locale) })}
        </p>
      )}
    </>
  );
}
