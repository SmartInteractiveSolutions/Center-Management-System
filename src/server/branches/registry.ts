import { and, count, eq, inArray } from "drizzle-orm";
import type { PgColumn, PgTable } from "drizzle-orm/pg-core";
import {
  campaignAttachments,
  campaignPhones,
  campaignRecipients,
  attendance,
  campaigns,
  cardBatches,
  charges,
  classSessions,
  enrollments,
  exams,
  grades,
  groupPauses,
  groups,
  levels,
  parents,
  paymentAllocations,
  paymentRequirementStudents,
  paymentRequirements,
  payments,
  phoneSends,
  permissionSets,
  receiptCounters,
  refunds,
  rooms,
  studentCards,
  students,
  subjects,
  teacherPhotos,
  teacherSubjects,
  teachers,
  termCleanups,
  user,
  whatsappPhones,
  whatsappTests,
} from "@/db/schema";
import type { Executor } from "@/db/types";

export type CountKey =
  | "students"
  | "parents"
  | "staffAccounts"
  | "groups"
  | "rooms"
  | "teachers"
  | "payments"
  | "attendance";

export type BranchTable = {
  name: string;
  table: PgTable;
  centerColumn: PgColumn;
  countAs?: CountKey;
};

/**
 * Every table holding branch data, in erase order: children first, because most
 * parent links are ON DELETE RESTRICT. Later stages add their tables (and counts).
 * `tests/server/branches/registry.test.ts` fails when a table with a `center_id` is neither here nor in the exceptions.
 */
export const BRANCH_TABLES: readonly BranchTable[] = [
  { name: "campaign_recipients", table: campaignRecipients, centerColumn: campaignRecipients.centerId },
  { name: "campaign_attachments", table: campaignAttachments, centerColumn: campaignAttachments.centerId },
  { name: "campaign_phones", table: campaignPhones, centerColumn: campaignPhones.centerId },
  { name: "campaigns", table: campaigns, centerColumn: campaigns.centerId },
  { name: "phone_sends", table: phoneSends, centerColumn: phoneSends.centerId },
  { name: "whatsapp_tests", table: whatsappTests, centerColumn: whatsappTests.centerId },
  { name: "whatsapp_phones", table: whatsappPhones, centerColumn: whatsappPhones.centerId },
  { name: "payment_allocations", table: paymentAllocations, centerColumn: paymentAllocations.centerId },
  { name: "refunds", table: refunds, centerColumn: refunds.centerId },
  { name: "payments", table: payments, centerColumn: payments.centerId, countAs: "payments" },
  { name: "charges", table: charges, centerColumn: charges.centerId },
  {
    name: "payment_requirement_students",
    table: paymentRequirementStudents,
    centerColumn: paymentRequirementStudents.centerId,
  },
  { name: "payment_requirements", table: paymentRequirements, centerColumn: paymentRequirements.centerId },
  { name: "receipt_counters", table: receiptCounters, centerColumn: receiptCounters.centerId },
  { name: "grades", table: grades, centerColumn: grades.centerId },
  { name: "exams", table: exams, centerColumn: exams.centerId },
  { name: "attendance", table: attendance, centerColumn: attendance.centerId, countAs: "attendance" },
  { name: "class_sessions", table: classSessions, centerColumn: classSessions.centerId },
  { name: "enrollments", table: enrollments, centerColumn: enrollments.centerId },
  { name: "student_cards", table: studentCards, centerColumn: studentCards.centerId },
  { name: "card_batches", table: cardBatches, centerColumn: cardBatches.centerId },
  // Counted as rows, hidden and soft-deleted ones included: the purge erases them all.
  { name: "students", table: students, centerColumn: students.centerId, countAs: "students" },
  { name: "parents", table: parents, centerColumn: parents.centerId, countAs: "parents" },
  { name: "term_cleanups", table: termCleanups, centerColumn: termCleanups.centerId },
  { name: "group_pauses", table: groupPauses, centerColumn: groupPauses.centerId },
  { name: "groups", table: groups, centerColumn: groups.centerId, countAs: "groups" },
  { name: "teacher_subjects", table: teacherSubjects, centerColumn: teacherSubjects.centerId },
  { name: "teacher_photos", table: teacherPhotos, centerColumn: teacherPhotos.centerId },
  { name: "teachers", table: teachers, centerColumn: teachers.centerId, countAs: "teachers" },
  { name: "rooms", table: rooms, centerColumn: rooms.centerId, countAs: "rooms" },
  { name: "levels", table: levels, centerColumn: levels.centerId },
  { name: "subjects", table: subjects, centerColumn: subjects.centerId },
  // One-branch sets (all-branches sets have a null center_id and are untouched). Erased
  // before the branch's users; their user.permission_set_id FK sets null (R2).
  { name: "permission_sets", table: permissionSets, centerColumn: permissionSets.centerId },
];

/** Tables with a `center_id` that are deliberately not in `BRANCH_TABLES`, with the reason. */
export const BRANCH_TABLE_EXCEPTIONS: Record<string, string> = {
  user: "erased by the user step of the purge; counted by role",
  activity_log: "kept after the purge; its center_id FK sets the column to null",
  code_prefixes: "kept forever so a branch letter and its numbers are never reused",
};

/** What a branch holds, for the deletion log. Keys with no source yet are 0. */
export async function branchCounts(ex: Executor, centerId: string): Promise<Record<CountKey, number>> {
  const counts: Record<CountKey, number> = {
    students: 0,
    parents: 0,
    staffAccounts: 0,
    groups: 0,
    rooms: 0,
    teachers: 0,
    payments: 0,
    attendance: 0,
  };
  for (const t of BRANCH_TABLES) {
    if (!t.countAs) continue;
    const [row] = await ex.select({ n: count() }).from(t.table).where(eq(t.centerColumn, centerId));
    counts[t.countAs] += row.n;
  }
  // Students and parents come from their tables above; only staff accounts are counted by role.
  const [staff] = await ex
    .select({ n: count() })
    .from(user)
    .where(and(eq(user.centerId, centerId), inArray(user.role, ["manager", "staff"])));
  counts.staffAccounts += staff.n;
  return counts;
}
