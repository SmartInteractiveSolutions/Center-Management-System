import { sql } from "drizzle-orm";
import { check, index, pgTable, primaryKey, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { centers } from "./centers";
// Only for `userPermissions`, which migration 0007 (Task 4) drops; the import goes with it.
import { user } from "./auth";

/**
 * A named set of access cells (spec §6, R1). `centerId` null means all branches;
 * otherwise only that branch's staff may hold it. Holders point at it through
 * `user.permission_set_id`.
 */
export const permissionSets = pgTable(
  "permission_sets",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    centerId: uuid("center_id").references(() => centers.id),
    name: text("name").notNull(),
    nameEn: text("name_en"),
    // `<area>.<verb>` keys (see PERMISSIONS in @/lib/permissions); unknown keys are ignored on load.
    permissions: text("permissions").array().notNull().default(sql`'{}'`),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => /* @__PURE__ */ new Date()),
  },
  (t) => [
    check("permission_sets_name_check", sql`char_length(btrim(${t.name})) BETWEEN 1 AND 80`),
    check(
      "permission_sets_name_en_check",
      sql`${t.nameEn} IS NULL OR char_length(btrim(${t.nameEn})) BETWEEN 1 AND 80`,
    ),
    // R3: a name is unique within its scope (one branch, or all branches).
    uniqueIndex("permission_sets_center_name_unique")
      .on(t.centerId, t.name)
      .where(sql`center_id IS NOT NULL`),
    uniqueIndex("permission_sets_global_name_unique").on(t.name).where(sql`center_id IS NULL`),
    index("permission_sets_center_idx").on(t.centerId),
  ],
);

export const userPermissions = pgTable(
  "user_permissions",
  {
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    permission: text("permission").notNull(),
  },
  (table) => [primaryKey({ columns: [table.userId, table.permission] })],
);
