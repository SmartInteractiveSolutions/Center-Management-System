import { pgTable, primaryKey, text } from "drizzle-orm/pg-core";
import { user } from "./auth";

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
