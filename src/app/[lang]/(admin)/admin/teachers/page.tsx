import type { Metadata } from "next";
import { Suspense } from "react";
import { AdminNotFound } from "@/components/AdminNotFound";
import { TeachersManager } from "@/components/teachers/TeachersManager";
import { db } from "@/db/client";
import { DEFAULT_LOCALE, isLocale } from "@/i18n/config";
import { getDictionary } from "@/i18n/get-dictionary";
import { areaRights } from "@/lib/permissions";
import { guardPage } from "@/server/guard";
import { listSubjects } from "@/server/setup/subjects";
import { listTeachers } from "@/server/setup/teachers";

export async function generateMetadata({
  params,
}: Pick<PageProps<"/[lang]/admin/teachers">, "params">): Promise<Metadata> {
  const { lang } = await params;
  const dict = await getDictionary(isLocale(lang) ? lang : DEFAULT_LOCALE);
  return { title: dict.meta.titles.teachers };
}

/** Teachers of the chosen branch, with subjects and photo. Guards itself (see layout). */
export default function TeachersPage() {
  return (
    <div className="mx-auto flex w-full max-w-5xl flex-col gap-6 px-4 py-5 md:px-8 md:py-8">
      <Suspense fallback={<div aria-hidden className="min-h-64" />}>
        <Teachers />
      </Suspense>
    </div>
  );
}

async function Teachers() {
  const guard = await guardPage("teachers.view");
  if (!guard) return <AdminNotFound />;
  const [teachers, subjects] = await Promise.all([
    listTeachers(db, guard.actor, guard.scope),
    listSubjects(db, guard.actor, guard.scope),
  ]);
  return (
    <TeachersManager
      teachers={teachers}
      subjects={subjects.map((s) => ({ id: s.id, centerId: s.centerId, name: s.name, nameEn: s.nameEn }))}
      canAdd={guard.scope.kind === "one"}
      addCenterId={guard.scope.kind === "one" ? guard.scope.centerId : null}
      rights={areaRights(guard.actor, "teachers")}
    />
  );
}
