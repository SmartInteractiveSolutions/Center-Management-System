import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  customType,
  foreignKey,
  index,
  integer,
  pgTable,
  primaryKey,
  smallint,
  text,
  time,
  timestamp,
  unique,
  uuid,
} from "drizzle-orm/pg-core";
import { centers } from "./centers";

const bytea = customType<{ data: Buffer; driverData: Buffer }>({
  dataType() {
    return "bytea";
  },
});

const id = () => uuid("id").primaryKey().defaultRandom();
const centerId = () =>
  uuid("center_id")
    .notNull()
    .references(() => centers.id);
const createdAt = () => timestamp("created_at", { withTimezone: true }).notNull().defaultNow();

export const levels = pgTable(
  "levels",
  {
    id: id(),
    centerId: centerId(),
    name: text("name").notNull(),
    nameEn: text("name_en"),
    sortOrder: integer("sort_order").notNull().default(0),
    createdAt: createdAt(),
  },
  (t) => [
    unique("levels_id_center_unique").on(t.id, t.centerId),
    unique("levels_center_name_unique").on(t.centerId, t.name),
    check("levels_name_check", sql`char_length(btrim(${t.name})) BETWEEN 1 AND 80`),
    check(
      "levels_name_en_check",
      sql`${t.nameEn} IS NULL OR char_length(btrim(${t.nameEn})) BETWEEN 1 AND 80`,
    ),
  ],
);

export const subjects = pgTable(
  "subjects",
  {
    id: id(),
    centerId: centerId(),
    name: text("name").notNull(),
    nameEn: text("name_en"),
    createdAt: createdAt(),
  },
  (t) => [
    unique("subjects_id_center_unique").on(t.id, t.centerId),
    unique("subjects_center_name_unique").on(t.centerId, t.name),
    check("subjects_name_check", sql`char_length(btrim(${t.name})) BETWEEN 1 AND 80`),
    check(
      "subjects_name_en_check",
      sql`${t.nameEn} IS NULL OR char_length(btrim(${t.nameEn})) BETWEEN 1 AND 80`,
    ),
  ],
);

export const rooms = pgTable(
  "rooms",
  {
    id: id(),
    centerId: centerId(),
    name: text("name").notNull(),
    capacity: integer("capacity").notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    unique("rooms_id_center_unique").on(t.id, t.centerId),
    unique("rooms_center_name_unique").on(t.centerId, t.name),
    check("rooms_name_check", sql`char_length(btrim(${t.name})) BETWEEN 1 AND 80`),
    check("rooms_capacity_check", sql`${t.capacity} BETWEEN 1 AND 500`),
  ],
);

export const teachers = pgTable(
  "teachers",
  {
    id: id(),
    centerId: centerId(),
    name: text("name").notNull(),
    nameEn: text("name_en"),
    phone: text("phone"),
    active: boolean("active").notNull().default(true),
    bio: text("bio"),
    bioEn: text("bio_en"),
    showOnWebsite: boolean("show_on_website").notNull().default(false),
    createdAt: createdAt(),
  },
  (t) => [
    unique("teachers_id_center_unique").on(t.id, t.centerId),
    unique("teachers_center_name_unique").on(t.centerId, t.name),
    check("teachers_name_check", sql`char_length(btrim(${t.name})) BETWEEN 1 AND 80`),
    check(
      "teachers_name_en_check",
      sql`${t.nameEn} IS NULL OR char_length(btrim(${t.nameEn})) BETWEEN 1 AND 80`,
    ),
    check(
      "teachers_bio_check",
      sql`(${t.bio} IS NULL OR char_length(btrim(${t.bio})) BETWEEN 1 AND 140) AND (${t.bioEn} IS NULL OR char_length(btrim(${t.bioEn})) BETWEEN 1 AND 140)`,
    ),
  ],
);

export const teacherSubjects = pgTable(
  "teacher_subjects",
  {
    centerId: centerId(),
    teacherId: uuid("teacher_id").notNull(),
    subjectId: uuid("subject_id").notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ columns: [t.teacherId, t.subjectId] }),
    foreignKey({
      columns: [t.teacherId, t.centerId],
      foreignColumns: [teachers.id, teachers.centerId],
      name: "teacher_subjects_teacher_fk",
    }).onDelete("cascade"),
    foreignKey({
      columns: [t.subjectId, t.centerId],
      foreignColumns: [subjects.id, subjects.centerId],
      name: "teacher_subjects_subject_fk",
    }).onDelete("restrict"),
  ],
);

export const teacherPhotos = pgTable(
  "teacher_photos",
  {
    teacherId: uuid("teacher_id").primaryKey(),
    centerId: centerId(),
    contentType: text("content_type").notNull(),
    bytes: bytea("bytes").notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    createdAt: createdAt(),
  },
  (t) => [
    foreignKey({
      columns: [t.teacherId, t.centerId],
      foreignColumns: [teachers.id, teachers.centerId],
      name: "teacher_photos_teacher_fk",
    }).onDelete("cascade"),
    check(
      "teacher_photos_type_check",
      sql`${t.contentType} IN ('image/png','image/jpeg','image/webp')`,
    ),
    check("teacher_photos_size_check", sql`octet_length(${t.bytes}) BETWEEN 1 AND 2097152`),
  ],
);

export const groups = pgTable(
  "groups",
  {
    id: id(),
    centerId: centerId(),
    levelId: uuid("level_id").notNull(),
    subjectId: uuid("subject_id").notNull(),
    teacherId: uuid("teacher_id").notNull(),
    roomId: uuid("room_id").notNull(),
    weekdays: smallint("weekdays").array().notNull(),
    startTime: time("start_time").notNull(),
    endTime: time("end_time").notNull(),
    monthlyFee: integer("monthly_fee").notNull(),
    active: boolean("active").notNull().default(true),
    showOnWebsite: boolean("show_on_website").notNull().default(false),
    createdAt: createdAt(),
  },
  (t) => [
    unique("groups_id_center_unique").on(t.id, t.centerId),
    foreignKey({
      columns: [t.levelId, t.centerId],
      foreignColumns: [levels.id, levels.centerId],
      name: "groups_level_fk",
    }).onDelete("restrict"),
    foreignKey({
      columns: [t.subjectId, t.centerId],
      foreignColumns: [subjects.id, subjects.centerId],
      name: "groups_subject_fk",
    }).onDelete("restrict"),
    foreignKey({
      columns: [t.teacherId, t.centerId],
      foreignColumns: [teachers.id, teachers.centerId],
      name: "groups_teacher_fk",
    }).onDelete("restrict"),
    foreignKey({
      columns: [t.roomId, t.centerId],
      foreignColumns: [rooms.id, rooms.centerId],
      name: "groups_room_fk",
    }).onDelete("restrict"),
    check(
      "groups_weekdays_check",
      sql`cardinality(${t.weekdays}) BETWEEN 1 AND 7 AND ${t.weekdays} <@ '{0,1,2,3,4,5,6}'::smallint[]`,
    ),
    check("groups_time_check", sql`${t.endTime} > ${t.startTime}`),
    check("groups_monthly_fee_check", sql`${t.monthlyFee} >= 0`),
    index("groups_center_idx").on(t.centerId),
    index("groups_room_idx").on(t.roomId),
  ],
);

export const groupPauses = pgTable(
  "group_pauses",
  {
    id: id(),
    centerId: centerId(),
    groupId: uuid("group_id").notNull(),
    fromMonth: text("from_month").notNull(),
    toMonth: text("to_month").notNull(),
    reason: text("reason"),
    createdAt: createdAt(),
  },
  (t) => [
    foreignKey({
      columns: [t.groupId, t.centerId],
      foreignColumns: [groups.id, groups.centerId],
      name: "group_pauses_group_fk",
    }).onDelete("cascade"),
    check(
      "group_pauses_month_format_check",
      sql`${t.fromMonth} ~ '^[0-9]{4}-(0[1-9]|1[0-2])$' AND ${t.toMonth} ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'`,
    ),
    check("group_pauses_order_check", sql`${t.fromMonth} <= ${t.toMonth}`),
    index("group_pauses_group_idx").on(t.groupId),
  ],
);
