import { sql } from "drizzle-orm";
import { type AnyPgColumn, boolean, check, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { user } from "./auth";

export const centers = pgTable(
  "centers",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    code: text("code").notNull().unique(),
    name: text("name").notNull(),
    nameEn: text("name_en"),
    codePrefix: text("code_prefix").notNull().unique(),
    address: text("address"),
    addressEn: text("address_en"),
    mapUrl: text("map_url"),
    phones: text("phones"),
    active: boolean("active").notNull().default(true),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    deletedBy: text("deleted_by").references((): AnyPgColumn => user.id, { onDelete: "set null" }),
    purgeAfter: timestamp("purge_after", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    check("centers_code_format_check", sql`${table.code} ~ '^[a-z][a-z0-9-]{1,29}$'`),
    check("centers_code_prefix_format_check", sql`${table.codePrefix} ~ '^[A-Z]{1,3}$'`),
    check("centers_deleted_check", sql`(${table.deletedAt} IS NULL) = (${table.purgeAfter} IS NULL)`),
  ],
);
