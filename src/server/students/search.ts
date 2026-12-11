import { and, asc, count, eq, sql } from "drizzle-orm";
import { levels, parents, studentCards, students } from "@/db/schema";
import type { Db } from "@/db/types";
import { requirePermission } from "@/lib/permissions";
import { formatStudentCode, parseScannedCode } from "@/lib/student-code";
import type { Actor } from "../actor";
import { centerFilter, type CenterScope } from "../scope";
import { queryMatches } from "./student-reads";
import { notHiddenStudent, visibleStudent } from "./visible";

// Ctrl+K student search and the dashboard's count (spec §5, §8). Both list only visible,
// active students: not deleted, not hidden by a clean-up, not inactive. A scanned code is
// the exception: like the Students page's scan, it opens an inactive or deleted student's
// profile (which says so, and offers restore), but never a hidden one. The branch and
// visibility filters sit inside the queries, before the limit, so nothing is filtered
// out of a capped result.

/** The student a scanned code opens; `retired` when it was a retired card of theirs. */
export type SearchExact = { studentId: string; retired: boolean };

export type StudentSearchResult = {
  id: string;
  code: string;
  fullName: string;
  levelName: string;
  levelNameEn: string | null;
};

/** A student the search may show: in the scope, visible and active. */
const searchable = (scope: CenterScope) =>
  and(centerFilter(students.centerId, scope), visibleStudent(), eq(students.status, "active"))!;

/** A student a scanned code may open: in the scope and not hidden (inactive and deleted ones too). */
const openable = (scope: CenterScope) => and(centerFilter(students.centerId, scope), notHiddenStudent())!;

/**
 * Ctrl+K's student search (`students.view`). `exact` is the one student whose ID or any card
 * ever held (current or retired) is the scanned code in any accepted form, inactive and
 * deleted ones included (their profile says so); never another branch's, nor a hidden one.
 * `results` are the visible, active matches by name, ID, card or phone, by name, at most `limit`.
 */
export async function searchStudents(
  db: Db,
  actor: Actor,
  scope: CenterScope,
  q: string,
  limit = 8,
): Promise<{ exact: SearchExact | null; results: StudentSearchResult[] }> {
  requirePermission(actor, "students.view");
  const query = q.trim();
  if (!query) return { exact: null, results: [] };

  const parsed = parseScannedCode(query);
  const code = parsed ? formatStudentCode(parsed.prefix, parsed.number) : null;
  const [exactRows, results] = await Promise.all([
    code
      ? db
          .select({ id: students.id, cardStatus: studentCards.status })
          .from(students)
          .leftJoin(
            studentCards,
            and(
              eq(studentCards.studentId, students.id),
              eq(studentCards.centerId, students.centerId),
              eq(studentCards.code, code),
            ),
          )
          .where(and(openable(scope), sql`(${students.code} = ${code} or ${studentCards.id} is not null)`))
          .orderBy(asc(students.id))
          .limit(1)
      : Promise.resolve([] as { id: string; cardStatus: "blank" | "active" | "retired" | null }[]),
    db
      .select({
        id: students.id,
        code: students.code,
        fullName: students.fullName,
        levelName: levels.name,
        levelNameEn: levels.nameEn,
      })
      .from(students)
      .innerJoin(levels, and(eq(levels.id, students.levelId), eq(levels.centerId, students.centerId)))
      .innerJoin(parents, and(eq(parents.id, students.parentId), eq(parents.centerId, students.centerId)))
      .where(and(searchable(scope), queryMatches(query)))
      .orderBy(asc(students.fullName), asc(students.code))
      .limit(Math.max(1, Math.floor(limit))),
  ]);
  const hit = exactRows[0];
  return { exact: hit ? { studentId: hit.id, retired: hit.cardStatus === "retired" } : null, results };
}

/**
 * The dashboard's numbers: visible, active students of the scope. "All branches" gives the
 * total; the per-branch split is for the reports stage. Numbers only: the page checks `students.view`.
 */
export async function dashboardCounts(db: Db, scope: CenterScope): Promise<{ students: number }> {
  const [row] = await db.select({ n: count() }).from(students).where(searchable(scope));
  return { students: row?.n ?? 0 };
}
