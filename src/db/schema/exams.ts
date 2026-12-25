import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  date,
  foreignKey,
  index,
  numeric,
  pgTable,
  text,
  timestamp,
  unique,
  uuid,
} from "drizzle-orm/pg-core";
import { user } from "./auth";
import { centers } from "./centers";
import { groups } from "./setup";
import { students } from "./students";

// Exams and their grades (platform spec §4, §6.11). Both tables carry `center_id` and sit in the
// branch registry; links inside a branch are composite (id, center_id) keys.

const id = () => uuid("id").primaryKey().defaultRandom();
const centerId = () =>
  uuid("center_id")
    .notNull()
    .references(() => centers.id, { onDelete: "restrict" });
const at = (name: string) => timestamp(name, { withTimezone: true }).notNull().defaultNow();
const userRef = (name: string) => text(name).references(() => user.id, { onDelete: "set null" });
/** A mark: half and quarter marks are common, so two decimals, kept exact by Postgres. */
const mark = (name: string) => numeric(name, { precision: 6, scale: 2, mode: "number" });

/** One exam of one group. The group never changes: its grades are that group's students'. */
export const exams = pgTable(
  "exams",
  {
    id: id(),
    centerId: centerId(),
    groupId: uuid("group_id").notNull(),
    title: text("title").notNull(),
    date: date("date", { mode: "string" }).notNull(),
    maxScore: mark("max_score").notNull(),
    createdBy: userRef("created_by"),
    createdAt: at("created_at"),
  },
  (t) => [
    foreignKey({
      columns: [t.groupId, t.centerId],
      foreignColumns: [groups.id, groups.centerId],
      name: "exams_group_fk",
    }).onDelete("restrict"),
    unique("exams_id_center_unique").on(t.id, t.centerId),
    check("exams_max_score_check", sql`${t.maxScore} > 0`),
    index("exams_group_idx").on(t.groupId, t.date),
    index("exams_center_idx").on(t.centerId, t.date),
  ],
);

/** One student's result: a score, or absent. No row means not graded yet. */
export const grades = pgTable(
  "grades",
  {
    id: id(),
    centerId: centerId(),
    examId: uuid("exam_id").notNull(),
    studentId: uuid("student_id").notNull(),
    score: mark("score"),
    absent: boolean("absent").notNull().default(false),
    gradedBy: userRef("graded_by"),
    gradedAt: at("graded_at"),
  },
  (t) => [
    foreignKey({
      columns: [t.examId, t.centerId],
      foreignColumns: [exams.id, exams.centerId],
      name: "grades_exam_fk",
    }).onDelete("cascade"),
    foreignKey({
      columns: [t.studentId, t.centerId],
      foreignColumns: [students.id, students.centerId],
      name: "grades_student_fk",
    }).onDelete("cascade"),
    unique("grades_exam_student_unique").on(t.examId, t.studentId),
    check(
      "grades_score_check",
      sql`(${t.absent} AND ${t.score} IS NULL) OR (NOT ${t.absent} AND ${t.score} IS NOT NULL AND ${t.score} >= 0)`,
    ),
    index("grades_student_idx").on(t.studentId),
    index("grades_center_idx").on(t.centerId),
  ],
);
