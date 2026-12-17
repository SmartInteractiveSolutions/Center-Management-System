import { sql } from "drizzle-orm";
import {
  check,
  date,
  foreignKey,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { user } from "./auth";
import { centers } from "./centers";
import { groups, levels } from "./setup";

// Stage 5: students, parents, cards and enrolment (spec 2026-12-10-students-design §5, §6, §11).
// Every table has a `center_id` and sits in the branch registry (src/server/branches/registry.ts).
// Links inside a branch are composite (id, center_id) foreign keys, as in setup.ts, so a row
// can never point at another branch's row. The exceptions are the ON DELETE SET NULL links
// (a card's student, a hidden row's clean-up): a composite SET NULL would also null the
// NOT NULL center_id, so those are plain single-column keys and the services keep them in branch.

const id = () => uuid("id").primaryKey().defaultRandom();
const centerId = () =>
  uuid("center_id")
    .notNull()
    .references(() => centers.id, { onDelete: "restrict" });
const createdAt = () => timestamp("created_at", { withTimezone: true }).notNull().defaultNow();
const userRef = (name: string) => text(name).references(() => user.id, { onDelete: "set null" });

/** A new-term clean-up (spec §10): hides a branch's students and parents, then erases them after 7 days. */
export const termCleanups = pgTable(
  "term_cleanups",
  {
    id: id(),
    centerId: centerId(),
    createdBy: userRef("created_by"),
    createdAt: createdAt(),
    purgeAfter: timestamp("purge_after", { withTimezone: true }).notNull(),
    undoneAt: timestamp("undone_at", { withTimezone: true }),
    undoneBy: userRef("undone_by"),
    counts: jsonb("counts").notNull().default({}),
  },
  (t) => [index("term_cleanups_center_idx").on(t.centerId)],
);

/** A run of card numbers reserved for one branch (spec §5). Never edited or deleted. */
export const cardBatches = pgTable(
  "card_batches",
  {
    id: id(),
    centerId: centerId(),
    firstNumber: integer("first_number").notNull(),
    lastNumber: integer("last_number").notNull(),
    count: integer("count").notNull(),
    note: text("note"),
    createdBy: userRef("created_by"),
    createdAt: createdAt(),
  },
  (t) => [
    unique("card_batches_id_center_unique").on(t.id, t.centerId),
    check("card_batches_count_check", sql`${t.count} = ${t.lastNumber} - ${t.firstNumber} + 1`),
    check("card_batches_count_range_check", sql`${t.count} BETWEEN 1 AND 10000`),
    check("card_batches_range_check", sql`${t.firstNumber} >= 1 AND ${t.lastNumber} <= 999999`),
    check(
      "card_batches_note_check",
      sql`${t.note} IS NULL OR char_length(btrim(${t.note})) BETWEEN 1 AND 60`,
    ),
    index("card_batches_center_idx").on(t.centerId),
  ],
);

/** One family per branch, found by phone (spec §6). Phones are stored as digits only. */
export const parents = pgTable(
  "parents",
  {
    id: id(),
    centerId: centerId(),
    name: text("name").notNull(),
    phone: text("phone").notNull(),
    phone2: text("phone2"),
    userId: userRef("user_id").unique("parents_user_unique"),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    cleanupId: uuid("cleanup_id").references(() => termCleanups.id, { onDelete: "set null" }),
    createdAt: createdAt(),
  },
  (t) => [
    unique("parents_id_center_unique").on(t.id, t.centerId),
    check("parents_name_check", sql`char_length(btrim(${t.name})) BETWEEN 1 AND 80`),
    check("parents_phone_check", sql`${t.phone} ~ '^[0-9]{8,15}$'`),
    check("parents_phone2_check", sql`${t.phone2} IS NULL OR ${t.phone2} ~ '^[0-9]{8,15}$'`),
    // Unique among the branch's visible parents: a deleted or clean-up-hidden family frees its phone.
    uniqueIndex("parents_center_phone_unique")
      .on(t.centerId, t.phone)
      .where(sql`deleted_at IS NULL AND cleanup_id IS NULL`),
    index("parents_center_idx").on(t.centerId),
    index("parents_cleanup_idx").on(t.cleanupId),
  ],
);

/** A student; `code` is the ID of the card they registered with, and never changes (spec §5). */
export const students = pgTable(
  "students",
  {
    id: id(),
    centerId: centerId(),
    code: text("code").notNull().unique("students_code_unique"),
    fullName: text("full_name").notNull(),
    levelId: uuid("level_id").notNull(),
    parentId: uuid("parent_id").notNull(),
    gender: text("gender").$type<"male" | "female">(),
    phone: text("phone"),
    school: text("school"),
    address: text("address"),
    notes: text("notes"),
    status: text("status").$type<"active" | "inactive">().notNull().default("active"),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    userId: userRef("user_id").unique("students_user_unique"),
    cleanupId: uuid("cleanup_id").references(() => termCleanups.id, { onDelete: "set null" }),
    createdBy: userRef("created_by"),
    createdAt: createdAt(),
  },
  (t) => [
    unique("students_id_center_unique").on(t.id, t.centerId),
    foreignKey({
      columns: [t.levelId, t.centerId],
      foreignColumns: [levels.id, levels.centerId],
      name: "students_level_fk",
    }).onDelete("restrict"),
    foreignKey({
      columns: [t.parentId, t.centerId],
      foreignColumns: [parents.id, parents.centerId],
      name: "students_parent_fk",
    }).onDelete("restrict"),
    check("students_code_check", sql`${t.code} ~ '^[A-Z]{1,3}-[0-9]{6}$'`),
    check("students_full_name_check", sql`char_length(btrim(${t.fullName})) BETWEEN 1 AND 80`),
    check("students_gender_check", sql`${t.gender} IS NULL OR ${t.gender} IN ('male', 'female')`),
    check("students_phone_check", sql`${t.phone} IS NULL OR ${t.phone} ~ '^[0-9]{8,15}$'`),
    check(
      "students_text_check",
      sql`(${t.school} IS NULL OR char_length(btrim(${t.school})) BETWEEN 1 AND 80) AND (${t.address} IS NULL OR char_length(btrim(${t.address})) BETWEEN 1 AND 160) AND (${t.notes} IS NULL OR char_length(btrim(${t.notes})) BETWEEN 1 AND 500)`,
    ),
    check("students_status_check", sql`${t.status} IN ('active', 'inactive')`),
    index("students_center_idx").on(t.centerId),
    index("students_parent_idx").on(t.parentId),
    index("students_level_idx").on(t.levelId),
    index("students_cleanup_idx").on(t.cleanupId),
  ],
);

/** One printed card (spec §5): blank → active (one student) → retired (lost or term). */
export const studentCards = pgTable(
  "student_cards",
  {
    id: id(),
    centerId: centerId(),
    batchId: uuid("batch_id").notNull(),
    number: integer("number").notNull(),
    code: text("code").notNull().unique("student_cards_code_unique"),
    status: text("status").$type<"blank" | "active" | "retired">().notNull().default("blank"),
    retiredReason: text("retired_reason").$type<"lost" | "term">(),
    studentId: uuid("student_id").references(() => students.id, { onDelete: "set null" }),
    assignedAt: timestamp("assigned_at", { withTimezone: true }),
    retiredAt: timestamp("retired_at", { withTimezone: true }),
  },
  (t) => [
    unique("student_cards_center_number_unique").on(t.centerId, t.number),
    foreignKey({
      columns: [t.batchId, t.centerId],
      foreignColumns: [cardBatches.id, cardBatches.centerId],
      name: "student_cards_batch_fk",
    }).onDelete("restrict"),
    // A student has at most one active card; retired cards keep their student link.
    uniqueIndex("student_cards_one_active").on(t.studentId).where(sql`status = 'active'`),
    check("student_cards_status_check", sql`${t.status} IN ('blank', 'active', 'retired')`),
    check(
      "student_cards_retired_reason_check",
      sql`${t.retiredReason} IS NULL OR ${t.retiredReason} IN ('lost', 'term')`,
    ),
    check("student_cards_number_check", sql`${t.number} BETWEEN 1 AND 999999`),
    check("student_cards_code_check", sql`${t.code} ~ '^[A-Z]{1,3}-[0-9]{6}$'`),
    check(
      "student_cards_blank_check",
      sql`(${t.status} = 'blank') = (${t.studentId} IS NULL AND ${t.assignedAt} IS NULL)`,
    ),
    check(
      "student_cards_retired_check",
      sql`(${t.status} = 'retired') = (${t.retiredReason} IS NOT NULL) AND (${t.status} = 'retired') = (${t.retiredAt} IS NOT NULL)`,
    ),
    // Retire a student's active card before hard-deleting them: the SET NULL FK would violate this.
    check("student_cards_active_check", sql`${t.status} <> 'active' OR ${t.studentId} IS NOT NULL`),
    index("student_cards_batch_idx").on(t.batchId),
    index("student_cards_student_idx").on(t.studentId),
  ],
);

/** A student in a group (spec §6). Ending sets `end_date`; rows are never deleted, so history stays. */
export const enrollments = pgTable(
  "enrollments",
  {
    id: id(),
    centerId: centerId(),
    studentId: uuid("student_id").notNull(),
    groupId: uuid("group_id").notNull(),
    startDate: date("start_date").notNull(),
    endDate: date("end_date"),
    // Integer piasters, like groups.monthly_fee; null means the group's fee.
    monthlyFeeOverride: integer("monthly_fee_override"),
    createdBy: userRef("created_by"),
    createdAt: createdAt(),
  },
  (t) => [
    foreignKey({
      columns: [t.studentId, t.centerId],
      foreignColumns: [students.id, students.centerId],
      name: "enrollments_student_fk",
    }).onDelete("cascade"),
    foreignKey({
      columns: [t.groupId, t.centerId],
      foreignColumns: [groups.id, groups.centerId],
      name: "enrollments_group_fk",
    }).onDelete("restrict"),
    unique("enrollments_id_center_unique").on(t.id, t.centerId),
    check("enrollments_dates_check", sql`${t.endDate} IS NULL OR ${t.endDate} >= ${t.startDate}`),
    check(
      "enrollments_fee_override_check",
      sql`${t.monthlyFeeOverride} IS NULL OR ${t.monthlyFeeOverride} >= 0`,
    ),
    uniqueIndex("enrollments_one_open").on(t.studentId, t.groupId).where(sql`end_date IS NULL`),
    // Full index: the partial enrollments_one_open can't serve the CASCADE lookup or ended enrolments.
    index("enrollments_student_idx").on(t.studentId),
    index("enrollments_group_idx").on(t.groupId),
    index("enrollments_center_idx").on(t.centerId),
  ],
);
