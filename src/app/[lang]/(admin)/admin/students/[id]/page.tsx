import type { Metadata } from "next";
import { ArrowLeft } from "lucide-react";
import Link from "next/link";
import { Suspense } from "react";
import { AdminNotFound } from "@/components/AdminNotFound";
import { Badge } from "@/components/ui/badge";
import { db } from "@/db/client";
import { DEFAULT_LOCALE, isLocale, localizePath } from "@/i18n/config";
import { currentLocale } from "@/i18n/current-locale";
import { getDictionary } from "@/i18n/get-dictionary";
import { guardPage, loadOrNull } from "@/server/guard";
import { getStudent } from "@/server/students/students";

type Props = PageProps<"/[lang]/admin/students/[id]">;

export async function generateMetadata({ params }: Pick<Props, "params">): Promise<Metadata> {
  const { lang } = await params;
  const dict = await getDictionary(isLocale(lang) ? lang : DEFAULT_LOCALE);
  return { title: dict.meta.titles.students };
}

/**
 * One student: for now the name and ID, which every link to a student opens (the full profile,
 * with its tabs, comes next). The shell is static; the id is read under Suspense (see layout).
 */
export default function StudentPage({ params }: Pick<Props, "params">) {
  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col gap-6 px-4 py-5 md:px-8 md:py-8">
      <Suspense fallback={<div aria-hidden className="min-h-64" />}>
        <Student params={params} />
      </Suspense>
    </div>
  );
}

async function Student({ params }: Pick<Props, "params">) {
  const guard = await guardPage("students.view");
  if (!guard) return <AdminNotFound />;
  const { id } = await params;
  const student = await loadOrNull(() => getStudent(db, guard.actor, guard.scope, id));
  if (!student) return <AdminNotFound />;

  const locale = await currentLocale();
  const s = (await getDictionary(locale)).client.students;

  return (
    <>
      <Link
        href={localizePath(locale, "/admin/students")}
        className="inline-flex w-fit items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground"
      >
        <ArrowLeft aria-hidden className="size-4 rtl:rotate-180" />
        {s.back}
      </Link>

      <header className="flex flex-col gap-1">
        <div className="flex flex-wrap items-center gap-2">
          <h1 className="me-auto text-2xl font-black">
            <bdi>{student.fullName}</bdi>
          </h1>
          {student.deleted ? (
            <Badge variant="destructive">{s.deletedStudent}</Badge>
          ) : (
            student.status === "inactive" && <Badge variant="secondary">{s.inactive}</Badge>
          )}
        </div>
        <p className="text-lg font-bold text-brand-800 dark:text-brand-300">
          <span className="sr-only">{s.studentId} </span>
          <bdi>{student.code}</bdi>
        </p>
      </header>

      <p className="text-sm text-muted-foreground">{s.profileSoon}</p>
    </>
  );
}
