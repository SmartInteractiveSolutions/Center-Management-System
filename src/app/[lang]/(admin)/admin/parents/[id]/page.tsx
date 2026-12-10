import type { Metadata } from "next";
import { ArrowLeft } from "lucide-react";
import Link from "next/link";
import { Suspense } from "react";
import { AdminNotFound } from "@/components/AdminNotFound";
import { ParentEditor } from "@/components/parents/ParentEditor";
import { LinkedLogin } from "@/components/students/LinkedLogin";
import { Badge } from "@/components/ui/badge";
import { db } from "@/db/client";
import { DEFAULT_LOCALE, isLocale, localizePath } from "@/i18n/config";
import { currentLocale } from "@/i18n/current-locale";
import { getDictionary } from "@/i18n/get-dictionary";
import { localName } from "@/i18n/local-name";
import { can } from "@/lib/permissions";
import { guardPage, loadOrNull } from "@/server/guard";
import { getParent } from "@/server/students/parents";

type Props = PageProps<"/[lang]/admin/parents/[id]">;

export async function generateMetadata({ params }: Pick<Props, "params">): Promise<Metadata> {
  const { lang } = await params;
  const dict = await getDictionary(isLocale(lang) ? lang : DEFAULT_LOCALE);
  return { title: dict.meta.titles.parents };
}

/** One family: its children, its name and phones, and its login. The shell is static; the id is read under Suspense. */
export default function ParentPage({ params }: Pick<Props, "params">) {
  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col gap-6 px-4 py-5 md:px-8 md:py-8">
      <Suspense fallback={<div aria-hidden className="min-h-64" />}>
        <Parent params={params} />
      </Suspense>
    </div>
  );
}

const sectionClass = "flex flex-col gap-4 rounded-xl bg-card p-4 ring-1 ring-foreground/10";

async function Parent({ params }: Pick<Props, "params">) {
  const guard = await guardPage("parents.view");
  if (!guard) return <AdminNotFound />;
  const { actor, scope } = guard;
  const { id } = await params;
  const parent = await loadOrNull(() => getParent(db, actor, scope, id));
  if (!parent) return <AdminNotFound />;

  const locale = await currentLocale();
  const client = (await getDictionary(locale)).client;
  const s = client.parents;
  const seesStudents = can(actor, "students.view");

  return (
    <>
      <Link
        href={localizePath(locale, "/admin/parents")}
        className="inline-flex w-fit items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground"
      >
        <ArrowLeft aria-hidden className="size-4 rtl:rotate-180" />
        {s.back}
      </Link>

      <div className="flex flex-wrap items-center gap-2">
        <h1 className="me-auto text-2xl font-black">
          <bdi>{parent.name}</bdi>
        </h1>
        {scope.kind === "all" && (
          <Badge variant="outline">
            <bdi>{localName({ name: parent.centerName, nameEn: parent.centerNameEn }, locale)}</bdi>
          </Badge>
        )}
      </div>

      <section aria-labelledby="parent-children" className={sectionClass}>
        <h2 id="parent-children" className="text-lg font-bold">
          {s.children}
        </h2>
        {parent.children.length === 0 ? (
          <p className="text-sm text-muted-foreground">{s.noChildren}</p>
        ) : (
          <ul className="flex flex-col gap-2">
            {parent.children.map((c) => {
              const name = (
                <>
                  <span className="font-bold">
                    <bdi>{c.fullName}</bdi>
                  </span>{" "}
                  · <bdi className="text-brand-800 dark:text-brand-300">{c.code}</bdi>
                </>
              );
              return (
                <li key={c.id} className="flex flex-wrap items-center gap-2 rounded-lg bg-muted/50 px-3 py-2 text-sm">
                  {seesStudents ? (
                    <Link
                      href={localizePath(locale, `/admin/students/${c.id}`)}
                      className="me-auto underline-offset-4 hover:underline"
                    >
                      {name}
                    </Link>
                  ) : (
                    <span className="me-auto">{name}</span>
                  )}
                  {c.deleted ? (
                    <Badge variant="destructive">{s.deleted}</Badge>
                  ) : (
                    c.status === "inactive" && <Badge variant="secondary">{s.inactive}</Badge>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </section>

      <section aria-labelledby="parent-details" className={sectionClass}>
        <h2 id="parent-details" className="text-lg font-bold">
          {s.detailsTitle}
        </h2>
        {can(actor, "parents.edit") ? (
          <ParentEditor
            key={`${parent.name}:${parent.phone}:${parent.phone2 ?? ""}`}
            parent={{ id: parent.id, name: parent.name, phone: parent.phone, phone2: parent.phone2 }}
          />
        ) : (
          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-sm">
            <dt className="text-muted-foreground">{s.name}</dt>
            <dd>
              <bdi>{parent.name}</bdi>
            </dd>
            <dt className="text-muted-foreground">{s.phone}</dt>
            <dd>
              <bdi dir="ltr">{parent.phone}</bdi>
            </dd>
            {parent.phone2 && (
              <>
                <dt className="text-muted-foreground">{s.phone2}</dt>
                <dd>
                  <bdi dir="ltr">{parent.phone2}</bdi>
                </dd>
              </>
            )}
          </dl>
        )}
      </section>

      <section aria-labelledby="parent-login" className={sectionClass}>
        <h2 id="parent-login" className="text-lg font-bold">
          {s.loginTitle}
        </h2>
        <LinkedLogin kind="parent" id={parent.id} login={parent.login} canManage={can(actor, "parents.edit")} />
      </section>
    </>
  );
}
