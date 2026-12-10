import type { Metadata } from "next";
import { ArrowLeft } from "lucide-react";
import Link from "next/link";
import { Suspense } from "react";
import { AdminNotFound } from "@/components/AdminNotFound";
import { StudentProfile } from "@/components/students/StudentProfile";
import { db } from "@/db/client";
import { DEFAULT_LOCALE, isLocale, localizePath } from "@/i18n/config";
import { currentLocale } from "@/i18n/current-locale";
import { getDictionary } from "@/i18n/get-dictionary";
import { can } from "@/lib/permissions";
import { guardPage, loadOrNull } from "@/server/guard";
import { studentBranchOptions, studentHistory } from "@/server/students/student-reads";
import { getStudent } from "@/server/students/students";

type Props = PageProps<"/[lang]/admin/students/[id]">;

export async function generateMetadata({ params }: Pick<Props, "params">): Promise<Metadata> {
  const { lang } = await params;
  const dict = await getDictionary(isLocale(lang) ? lang : DEFAULT_LOCALE);
  return { title: dict.meta.titles.students };
}

/**
 * The student profile (spec §8.2): header, tabs, the lost card and the logins. The shell is
 * static; the id is read under Suspense (see layout).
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
  const { actor, scope } = guard;
  const { id } = await params;
  const student = await loadOrNull(() => getStudent(db, actor, scope, id));
  if (!student) return <AdminNotFound />;

  const canEdit = can(actor, "students.edit");
  const [history, options, locale] = await Promise.all([
    studentHistory(db, actor, scope, student.id),
    canEdit ? studentBranchOptions(db, actor, scope, student.centerId) : null,
    currentLocale(),
  ]);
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

      <StudentProfile
        student={student}
        history={history}
        options={options}
        permissions={{
          edit: canEdit,
          delete: can(actor, "students.delete"),
          parentsView: can(actor, "parents.view"),
          parentsEdit: can(actor, "parents.edit"),
        }}
        showBranch={scope.kind === "all"}
      />
    </>
  );
}
