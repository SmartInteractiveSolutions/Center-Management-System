import type { Metadata } from "next";
import { Suspense } from "react";
import { AdminNotFound } from "@/components/AdminNotFound";
import { StudentsList, type StudentFilters } from "@/components/students/StudentsList";
import { db } from "@/db/client";
import { DEFAULT_LOCALE, isLocale } from "@/i18n/config";
import { getDictionary } from "@/i18n/get-dictionary";
import { can } from "@/lib/permissions";
import { guardPage } from "@/server/guard";
import { isUuid } from "@/server/scope";
import { studentFormOptions } from "@/server/students/student-reads";
import { listStudents } from "@/server/students/students";

export async function generateMetadata({
  params,
}: Pick<PageProps<"/[lang]/admin/students">, "params">): Promise<Metadata> {
  const { lang } = await params;
  const dict = await getDictionary(isLocale(lang) ? lang : DEFAULT_LOCALE);
  return { title: dict.meta.titles.students };
}

/** Students with search (a scan field) and filters. The shell is static; the guard and the data sit under Suspense (see layout). */
export default function StudentsPage({ searchParams }: Pick<PageProps<"/[lang]/admin/students">, "searchParams">) {
  return (
    <div className="mx-auto flex w-full max-w-5xl flex-col gap-6 px-4 py-5 md:px-8 md:py-8">
      <Suspense fallback={<div aria-hidden className="min-h-64" />}>
        <Students searchParams={searchParams} />
      </Suspense>
    </div>
  );
}

/** The first value of a query parameter, if it is text. */
function first(v: string | string[] | undefined): string | undefined {
  const s = Array.isArray(v) ? v[0] : v;
  return typeof s === "string" ? s : undefined;
}

const STATUSES = ["active", "inactive", "deleted"] as const;

async function Students({ searchParams }: Pick<PageProps<"/[lang]/admin/students">, "searchParams">) {
  const guard = await guardPage("students.view");
  if (!guard) return <AdminNotFound />;
  const { actor, scope } = guard;
  // Levels and groups belong to one branch; in "All branches" only the search and status apply.
  const branchChosen = scope.kind === "one";

  const sp = await searchParams;
  const uuid = (name: string) => {
    const v = first(sp[name]);
    return branchChosen && isUuid(v) ? v : ""; // anything else is ignored
  };
  const status = first(sp.status);
  const filters: StudentFilters = {
    q: first(sp.q)?.trim().slice(0, 80) ?? "",
    levelId: uuid("level"),
    groupId: uuid("group"),
    status: STATUSES.find((x) => x === status) ?? "",
  };

  const [{ rows, truncated }, options] = await Promise.all([
    listStudents(db, actor, scope, {
      q: filters.q,
      levelId: filters.levelId || undefined,
      groupId: filters.groupId || undefined,
      status: filters.status || undefined,
    }),
    branchChosen ? studentFormOptions(db, actor, scope) : { levels: [], groups: [] },
  ]);

  return (
    <StudentsList
      rows={rows}
      truncated={truncated}
      filters={filters}
      levels={options.levels}
      groups={options.groups}
      canAdd={can(actor, "students.add")}
      canRestore={can(actor, "students.delete")}
      branchChosen={branchChosen}
      showBranch={!branchChosen}
    />
  );
}
