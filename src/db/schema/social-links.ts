import { sql } from "drizzle-orm";
import { check, integer, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";

/** The kinds of link the public page knows an icon for. */
export const SOCIAL_LINK_KINDS = ["whatsapp", "tiktok", "facebook", "instagram", "youtube", "website"] as const;

/**
 * The centre's social links, shown on the public `/links` page (the QR code on the back of the
 * student card points there). Centre-wide: no `center_id`, so not a branch table.
 */
export const socialLinks = pgTable(
  "social_links",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    label: text("label").notNull(),
    url: text("url").notNull(),
    kind: text("kind").notNull(),
    sortOrder: integer("sort_order").notNull().default(0),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    check("social_links_url_check", sql`${table.url} like 'https://%'`),
    check(
      "social_links_kind_check",
      sql`${table.kind} in ('whatsapp','tiktok','facebook','instagram','youtube','website')`,
    ),
  ],
);
