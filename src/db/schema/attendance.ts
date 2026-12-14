import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  date,
  foreignKey,
  index,
  pgTable,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { user } from "./auth";
import { centers } from "./centers";
import { groups } from "./setup";
import { students } from "./students";

// Front-desk attendance (spec 2026-12-14-attendance-design §5.1). Both tables carry `center_id`
// and sit in the branch registry; links inside a branch are composite (id, center_id) keys.

const id = () => uuid("id").primaryKey().defaultRandom();
const centerId = () =>
  uuid("center_id")
    .notNull()
    .references(() => centers.id, { onDelete: "restrict" });
const createdAt = () => timestamp("created_at", { withTimezone: true }).notNull().defaultNow();
const userRef = (name: string) => text(name).references(() => user.id, { onDelete: "set null" });

export type AttendanceStatus = "present" | "late" | "absent" | "excused";
export type AttendanceMethod = "scan" | "manual" | "close";

/** One class of one group on one Cairo day. `closed_at` null means it is still open. */
export const classSessions = pgTable(
  "class_sessions",
  {
    id: id(),
    centerId: centerId(),
    groupId: uuid("group_id").notNull(),
    date: date("date", { mode: "string" }).notNull(),
    openedBy: userRef("opened_by"),
    openedAt: timestamp("opened_at", { withTimezone: true }).notNull().defaultNow(),
    closedBy: userRef("closed_by"),
    closedAt: timestamp("closed_at", { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [
    foreignKey({
      columns: [t.groupId, t.centerId],
      foreignColumns: [groups.id, groups.centerId],
      name: "class_sessions_group_fk",
    }).onDelete("restrict"),
    unique("class_sessions_id_center_unique").on(t.id, t.centerId),
    uniqueIndex("class_sessions_group_date_unique").on(t.groupId, t.date),
    index("class_sessions_center_idx").on(t.centerId),
  ],
);

/** One student's mark in one session. `guest` rows are students not on the group's roster. */
export const attendance = pgTable(
  "attendance",
  {
    id: id(),
    centerId: centerId(),
    sessionId: uuid("session_id").notNull(),
    studentId: uuid("student_id").notNull(),
    status: text("status").$type<AttendanceStatus>().notNull(),
    method: text("method").$type<AttendanceMethod>().notNull(),
    guest: boolean("guest").notNull().default(false),
    markedBy: userRef("marked_by"),
    markedAt: timestamp("marked_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({
      columns: [t.sessionId, t.centerId],
      foreignColumns: [classSessions.id, classSessions.centerId],
      name: "attendance_session_fk",
    }).onDelete("cascade"),
    foreignKey({
      columns: [t.studentId, t.centerId],
      foreignColumns: [students.id, students.centerId],
      name: "attendance_student_fk",
    }).onDelete("cascade"),
    unique("attendance_session_student_unique").on(t.sessionId, t.studentId),
    check("attendance_status_check", sql`${t.status} IN ('present', 'late', 'absent', 'excused')`),
    check("attendance_method_check", sql`${t.method} IN ('scan', 'manual', 'close')`),
    index("attendance_student_idx").on(t.studentId),
    index("attendance_center_idx").on(t.centerId),
  ],
);
