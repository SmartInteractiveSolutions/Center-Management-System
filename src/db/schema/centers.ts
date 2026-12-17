import { sql } from "drizzle-orm";
import {
  type AnyPgColumn,
  boolean,
  check,
  index,
  integer,
  pgTable,
  text,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";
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
    // The first month billed, `YYYY-MM` (Cairo): no monthly fee is created for an earlier one.
    // Null means no limit. No screen sets it.
    feesFrom: text("fees_from"),
    active: boolean("active").notNull().default(true),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    deletedBy: text("deleted_by").references((): AnyPgColumn => user.id, { onDelete: "set null" }),
    purgeAfter: timestamp("purge_after", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    check("centers_code_format_check", sql`${table.code} ~ '^[a-z][a-z0-9-]{1,29}$'`),
    check("centers_code_prefix_format_check", sql`${table.codePrefix} ~ '^[A-Z]{1,3}$'`),
    check("centers_fees_from_format_check", sql`${table.feesFrom} ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'`),
    check("centers_deleted_check", sql`(${table.deletedAt} IS NULL) = (${table.purgeAfter} IS NULL)`),
  ],
);

/**
 * Every branch letter ever used, with the highest card number issued under it (spec §3,
 * §5). Kept forever: when a branch is erased its row stays with `center_id` set to null,
 * so the letter is never given to a new branch and no student ID is ever issued twice.
 */
export const codePrefixes = pgTable(
  "code_prefixes",
  {
    prefix: text("prefix").primaryKey(),
    lastNumber: integer("last_number").notNull().default(0),
    centerId: uuid("center_id").references(() => centers.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check("code_prefixes_prefix_format_check", sql`${t.prefix} ~ '^[A-Z]{1,3}$'`),
    check("code_prefixes_last_number_check", sql`${t.lastNumber} BETWEEN 0 AND 999999`),
    index("code_prefixes_center_idx").on(t.centerId),
  ],
);
