import { index, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";

/**
 * Failed sign-in attempts, for the DB-backed login throttle (`@/server/login-throttle`).
 * One row per failure per key; `key` is "user:<normalized username>" or "ip:<client ip>".
 * Rows older than the throttle window are pruned opportunistically.
 */
export const loginAttempts = pgTable(
  "login_attempts",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    key: text("key").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index("login_attempts_key_created_at_idx").on(table.key, table.createdAt)],
);
