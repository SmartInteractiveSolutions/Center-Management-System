import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  date,
  foreignKey,
  index,
  integer,
  pgTable,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { user } from "./auth";
import { centers } from "./centers";
import { enrollments, students } from "./students";
import { groups, levels } from "./setup";

// Front-desk payments (spec 2026-12-14-payments-design §5.1). Every table carries `center_id`
// and sits in the branch registry; links inside a branch are composite (id, center_id) keys.
// Money is integer piasters. The waived/voided checks do not demand the actor once the row is
// marked: the actor columns are ON DELETE SET NULL, and deleting a staff account must not fail.

const id = () => uuid("id").primaryKey().defaultRandom();
const centerId = () =>
  uuid("center_id")
    .notNull()
    .references(() => centers.id, { onDelete: "restrict" });
const createdAt = () => timestamp("created_at", { withTimezone: true }).notNull().defaultNow();
const userRef = (name: string) => text(name).references(() => user.id, { onDelete: "set null" });

export type ChargeKind = "monthly" | "requirement";
export type RequirementTarget = "group" | "level" | "students";

/** One-off charges («متطلبات الدفع»); `students` targets list their students in a child table. */
export const paymentRequirements = pgTable(
  "payment_requirements",
  {
    id: id(),
    centerId: centerId(),
    title: text("title").notNull(),
    amount: integer("amount").notNull(),
    optional: boolean("optional").notNull().default(false),
    target: text("target").$type<RequirementTarget>().notNull(),
    groupId: uuid("group_id"),
    levelId: uuid("level_id"),
    dueDate: date("due_date", { mode: "string" }).notNull(),
    createdBy: userRef("created_by"),
    createdAt: createdAt(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({
      columns: [t.groupId, t.centerId],
      foreignColumns: [groups.id, groups.centerId],
      name: "payment_requirements_group_fk",
    }).onDelete("restrict"),
    foreignKey({
      columns: [t.levelId, t.centerId],
      foreignColumns: [levels.id, levels.centerId],
      name: "payment_requirements_level_fk",
    }).onDelete("restrict"),
    unique("payment_requirements_id_center_unique").on(t.id, t.centerId),
    check("payment_requirements_amount_check", sql`${t.amount} > 0`),
    check("payment_requirements_target_value_check", sql`${t.target} IN ('group', 'level', 'students')`),
    check(
      "payment_requirements_target_check",
      sql`(${t.target} = 'group' AND ${t.groupId} IS NOT NULL AND ${t.levelId} IS NULL)
        OR (${t.target} = 'level' AND ${t.levelId} IS NOT NULL AND ${t.groupId} IS NULL)
        OR (${t.target} = 'students' AND ${t.groupId} IS NULL AND ${t.levelId} IS NULL)`,
    ),
    index("payment_requirements_center_idx").on(t.centerId),
  ],
);

/** The chosen students of a `students` requirement. */
export const paymentRequirementStudents = pgTable(
  "payment_requirement_students",
  {
    id: id(),
    centerId: centerId(),
    requirementId: uuid("requirement_id").notNull(),
    studentId: uuid("student_id").notNull(),
  },
  (t) => [
    foreignKey({
      columns: [t.requirementId, t.centerId],
      foreignColumns: [paymentRequirements.id, paymentRequirements.centerId],
      name: "payment_requirement_students_requirement_fk",
    }).onDelete("cascade"),
    foreignKey({
      columns: [t.studentId, t.centerId],
      foreignColumns: [students.id, students.centerId],
      name: "payment_requirement_students_student_fk",
    }).onDelete("cascade"),
    unique("payment_requirement_students_unique").on(t.requirementId, t.studentId),
    index("payment_requirement_students_student_idx").on(t.studentId),
    index("payment_requirement_students_center_idx").on(t.centerId),
  ],
);

/** Everything a student owes: a monthly fee of an enrolment, or a one-off requirement. */
export const charges = pgTable(
  "charges",
  {
    id: id(),
    centerId: centerId(),
    studentId: uuid("student_id").notNull(),
    kind: text("kind").$type<ChargeKind>().notNull(),
    enrollmentId: uuid("enrollment_id"),
    // `YYYY-MM` in Cairo time; set for monthly charges only.
    period: text("period"),
    requirementId: uuid("requirement_id"),
    // Snapshot of the fee when the charge was created.
    amount: integer("amount").notNull(),
    // The desk changed this one's amount by hand: a requirement's new amount leaves it alone.
    adjusted: boolean("adjusted").notNull().default(false),
    dueDate: date("due_date", { mode: "string" }).notNull(),
    waivedAt: timestamp("waived_at", { withTimezone: true }),
    waivedBy: userRef("waived_by"),
    waiveReason: text("waive_reason"),
    // Null means created automatically.
    createdBy: userRef("created_by"),
    createdAt: createdAt(),
  },
  (t) => [
    foreignKey({
      columns: [t.studentId, t.centerId],
      foreignColumns: [students.id, students.centerId],
      name: "charges_student_fk",
    }).onDelete("cascade"),
    foreignKey({
      columns: [t.enrollmentId, t.centerId],
      foreignColumns: [enrollments.id, enrollments.centerId],
      name: "charges_enrollment_fk",
    }).onDelete("cascade"),
    foreignKey({
      columns: [t.requirementId, t.centerId],
      foreignColumns: [paymentRequirements.id, paymentRequirements.centerId],
      name: "charges_requirement_fk",
    }).onDelete("cascade"),
    unique("charges_id_center_unique").on(t.id, t.centerId),
    unique("charges_enrollment_period_unique").on(t.enrollmentId, t.period),
    unique("charges_requirement_student_unique").on(t.requirementId, t.studentId),
    check("charges_amount_check", sql`${t.amount} > 0`),
    check(
      "charges_kind_check",
      sql`(${t.kind} = 'monthly' AND ${t.enrollmentId} IS NOT NULL AND ${t.period} IS NOT NULL AND ${t.requirementId} IS NULL)
        OR (${t.kind} = 'requirement' AND ${t.requirementId} IS NOT NULL AND ${t.enrollmentId} IS NULL AND ${t.period} IS NULL)`,
    ),
    check("charges_period_format_check", sql`${t.period} IS NULL OR ${t.period} ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'`),
    check(
      "charges_waived_check",
      sql`(${t.waivedAt} IS NULL AND ${t.waivedBy} IS NULL AND ${t.waiveReason} IS NULL)
        OR (${t.waivedAt} IS NOT NULL AND ${t.waiveReason} IS NOT NULL)`,
    ),
    index("charges_student_idx").on(t.studentId),
    index("charges_center_due_idx").on(t.centerId, t.dueDate),
  ],
);

/** Money in. Never deleted (except with the student); a cancelled receipt keeps its row and is marked void. */
export const payments = pgTable(
  "payments",
  {
    id: id(),
    centerId: centerId(),
    studentId: uuid("student_id").notNull(),
    receiptNo: integer("receipt_no").notNull(),
    amount: integer("amount").notNull(),
    receivedBy: userRef("received_by"),
    receivedAt: timestamp("received_at", { withTimezone: true }).notNull().defaultNow(),
    note: text("note"),
    voidedAt: timestamp("voided_at", { withTimezone: true }),
    voidedBy: userRef("voided_by"),
    voidReason: text("void_reason"),
    // Snapshots taken when saved, so a reprint shows the same slip.
    owesAfter: integer("owes_after").notNull(),
    creditAfter: integer("credit_after").notNull(),
  },
  (t) => [
    foreignKey({
      columns: [t.studentId, t.centerId],
      foreignColumns: [students.id, students.centerId],
      name: "payments_student_fk",
    }).onDelete("cascade"),
    unique("payments_id_center_unique").on(t.id, t.centerId),
    unique("payments_center_receipt_unique").on(t.centerId, t.receiptNo),
    check("payments_amount_check", sql`${t.amount} > 0`),
    check("payments_owes_after_check", sql`${t.owesAfter} >= 0`),
    check("payments_credit_after_check", sql`${t.creditAfter} >= 0`),
    check(
      "payments_voided_check",
      sql`(${t.voidedAt} IS NULL AND ${t.voidedBy} IS NULL AND ${t.voidReason} IS NULL)
        OR (${t.voidedAt} IS NOT NULL AND ${t.voidReason} IS NOT NULL)`,
    ),
    index("payments_student_idx").on(t.studentId),
    index("payments_center_received_idx").on(t.centerId, t.receivedAt),
  ],
);

/**
 * How a payment's money was applied to fees. Never updated, and deleted by the app only when an
 * ended enrolment's fee is forgiven by itself (its `on_receipt` false rows, ruling 25): credit
 * applied later adds new rows, so one payment can pay one fee in several rows. `on_receipt`
 * marks the rows written when the payment was taken (what the receipt prints).
 */
export const paymentAllocations = pgTable(
  "payment_allocations",
  {
    id: id(),
    centerId: centerId(),
    paymentId: uuid("payment_id").notNull(),
    chargeId: uuid("charge_id").notNull(),
    amount: integer("amount").notNull(),
    onReceipt: boolean("on_receipt").notNull().default(false),
    createdAt: createdAt(),
  },
  (t) => [
    foreignKey({
      columns: [t.paymentId, t.centerId],
      foreignColumns: [payments.id, payments.centerId],
      name: "payment_allocations_payment_fk",
    }).onDelete("cascade"),
    foreignKey({
      columns: [t.chargeId, t.centerId],
      foreignColumns: [charges.id, charges.centerId],
      name: "payment_allocations_charge_fk",
    }).onDelete("cascade"),
    check("payment_allocations_amount_check", sql`${t.amount} > 0`),
    index("payment_allocations_payment_idx").on(t.paymentId),
    index("payment_allocations_charge_idx").on(t.chargeId),
    index("payment_allocations_center_idx").on(t.centerId),
  ],
);

/** Money out, only from credit. Final: a mistaken refund is corrected by taking a payment. */
export const refunds = pgTable(
  "refunds",
  {
    id: id(),
    centerId: centerId(),
    studentId: uuid("student_id").notNull(),
    amount: integer("amount").notNull(),
    reason: text("reason").notNull(),
    refundedBy: userRef("refunded_by"),
    refundedAt: timestamp("refunded_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({
      columns: [t.studentId, t.centerId],
      foreignColumns: [students.id, students.centerId],
      name: "refunds_student_fk",
    }).onDelete("cascade"),
    check("refunds_amount_check", sql`${t.amount} > 0`),
    index("refunds_student_idx").on(t.studentId),
    index("refunds_center_idx").on(t.centerId),
  ],
);

/** The last receipt number given in a branch; numbers run 1, 2, 3… and are never reused. */
export const receiptCounters = pgTable("receipt_counters", {
  centerId: uuid("center_id")
    .primaryKey()
    .references(() => centers.id, { onDelete: "restrict" }),
  lastNo: integer("last_no").notNull(),
});
