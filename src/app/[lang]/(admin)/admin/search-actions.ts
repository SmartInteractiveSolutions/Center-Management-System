"use server";

import { db } from "@/db/client";
import type { ActionResult } from "@/lib/action-result";
import { authorize, runQuery } from "@/server/guard";
import { searchStudents, type SearchExact, type StudentSearchResult } from "@/server/students/search";

/** Ctrl+K's student search. Read-only: no refresh, so typing and scanning stay fast. */
export async function searchStudentsAction(
  q: string,
): Promise<ActionResult<{ exact: SearchExact | null; results: StudentSearchResult[] }>> {
  return runQuery(async () => {
    const { actor, scope } = await authorize("students.view");
    return searchStudents(db, actor, scope, typeof q === "string" ? q.slice(0, 80) : "");
  });
}
