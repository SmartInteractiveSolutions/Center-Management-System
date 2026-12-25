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
import { can, canAny } from "@/lib/permissions";
import { studentAttendance } from "@/server/attendance/history";
import { studentExams } from "@/server/exams/exams";
import { guardPage, loadOrNull } from "@/server/guard";
import { studentMoney } from "@/server/payments/student-money";
import { studentBranchOptions, studentHistory } from "@/server/students/student-reads";
import { retiredCardCode } from "@/lib/retired-card";
import { getStudent } from "@/server/students/students";

type Props = PageProps<"/[lang]/admin/students/[id]">;

export async function generateMetadata({ params }: Pick<Props, "params">): Promise<Metadata> {
  const { lang } = await params;
  const dict = await getDictionary(isLocale(lang) ? lang : DEFAULT_LOCALE);
  return { title: dict.meta.titles.students };
}

/**
 * The student profile (spec §8.2): header, tabs, the lost card and the logins; with
 * `attendance.view`, the «الحضور» tab; with `payments.view`, the «المدفوعات» tab; with `exams.view`, «الدرجات». The shell is
 * static; the id is read under Suspense (see layout), so neither is read at build time.
 */
export default function StudentPage({ params, searchParams }: Pick<Props, "params" | "searchParams">) {
  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col gap-6 px-4 py-5 md:px-8 md:py-8">
      <Suspense fallback={<div aria-hidden className="min-h-64" />}>
        <Student params={params} searchParams={searchParams} />
      </Suspense>
    </div>
  );
}

async function Student({ params, searchParams }: Pick<Props, "params" | "searchParams">) {
  const guard = await guardPage("students.view");
  if (!guard) return <AdminNotFound />;
  const { actor, scope } = guard;
  const { id } = await params;
  const { retired } = await searchParams;
  const student = await loadOrNull(() => getStudent(db, actor, scope, id));
  if (!student) return <AdminNotFound />;

  const canEdit = can(actor, "students.edit");
  const [history, attendance, money, grades, options, locale] = await Promise.all([
    studentHistory(db, actor, scope, student.id),
    can(actor, "attendance.view") ? studentAttendance(db, actor, scope, student.id) : null,
    can(actor, "payments.view") ? studentMoney(db, actor, scope, student.id) : null,
    can(actor, "exams.view") ? studentExams(db, actor, scope, student.id) : null,
    canEdit ? studentBranchOptions(db, actor, scope, student.centerId) : null,
    currentLocale(),
  ]);
  const s = (await getDictionary(locale)).client.students;
  const retiredCode = retiredCardCode(student.cards, retired);
  // Money is written in one branch: in "All branches" the tab is read-only and asks for one.
  const one = scope.kind === "one";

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
        attendance={attendance}
        payments={
          money && {
            money,
            rights: {
              add: one && can(actor, "payments.add"),
              edit: one && can(actor, "payments.edit"),
              delete: one && can(actor, "payments.delete"),
            },
            chooseBranch: !one && canAny(actor, ["payments.add", "payments.edit", "payments.delete"]),
          }
        }
        grades={grades}
        options={options}
        permissions={{
          edit: canEdit,
          delete: can(actor, "students.delete"),
          parentsView: can(actor, "parents.view"),
          parentsEdit: can(actor, "parents.edit"),
        }}
        showBranch={scope.kind === "all"}
        retiredCode={retiredCode}
      />
    </>
  );
}
