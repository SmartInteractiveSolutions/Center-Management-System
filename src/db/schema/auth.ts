import { relations, sql } from "drizzle-orm";
import {
  pgTable,
  text,
  timestamp,
  boolean,
  index,
  uniqueIndex,
  uuid,
  check,
} from "drizzle-orm/pg-core";
import { centers } from "./centers";
import { permissionSets } from "./permissions";

export const user = pgTable(
  "user",
  {
    id: text("id").primaryKey(),
    name: text("name").notNull(),
    email: text("email").notNull().unique(),
    emailVerified: boolean("email_verified").default(false).notNull(),
    image: text("image"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .$onUpdate(() => /* @__PURE__ */ new Date())
      .notNull(),
    // NOT NULL since 0002: every account logs in by username.
    username: text("username").notNull().unique(),
    displayUsername: text("display_username"),
    role: text("role").notNull(),
    banned: boolean("banned").default(false),
    banReason: text("ban_reason"),
    banExpires: timestamp("ban_expires", { withTimezone: true }),
    // Hand-edited after generation: FK to centers. Null only for the developer and the owner.
    centerId: uuid("center_id").references(() => centers.id),
    phone: text("phone"),
    // Added in 0004: the user's saved interface language (mirrors LOCALES in @/i18n/config).
    locale: text("locale").notNull().default("ar"),
    // Added in 0006: a staff account's permission set (spec §6). Null means no access (R2).
    permissionSetId: uuid("permission_set_id").references(() => permissionSets.id, {
      onDelete: "set null",
    }),
  },
  (table) => [
    // Hand-added: the all-centers roles (developer, owner; see isAllCentersRole in
    // @/lib/roles) have no center; every other role belongs to exactly one. The name
    // predates the developer role (0003 widened it) and is kept for migration history.
    check(
      "user_owner_center_check",
      sql`(${table.role} IN ('developer', 'owner')) = (${table.centerId} IS NULL)`,
    ),
    index("user_center_id_idx").on(table.centerId),
    // Added in 0002, widened in 0003: only the app's roles are valid (mirrors ROLES in @/lib/roles).
    check(
      "user_role_check",
      sql`${table.role} IN ('developer', 'owner', 'manager', 'staff', 'student', 'parent')`,
    ),
    // Hand-added in 0004: only the supported languages.
    check("user_locale_check", sql`${table.locale} IN ('ar', 'en')`),
    // Added in 0002: at most one owner (partial unique index over the owner rows).
    uniqueIndex("user_single_owner").on(table.role).where(sql`role = 'owner'`),
    // Added in 0003: at most one developer.
    uniqueIndex("user_single_developer").on(table.role).where(sql`role = 'developer'`),
    // Added in 0006: only staff hold a set; a manager never keeps one (spec §12.5).
    check(
      "user_permission_set_staff_check",
      sql`${table.role} = 'staff' OR ${table.permissionSetId} IS NULL`,
    ),
    index("user_permission_set_idx").on(table.permissionSetId),
  ],
);

export const session = pgTable(
  "session",
  {
    id: text("id").primaryKey(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    token: text("token").notNull().unique(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .$onUpdate(() => /* @__PURE__ */ new Date())
      .notNull(),
    ipAddress: text("ip_address"),
    userAgent: text("user_agent"),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    impersonatedBy: text("impersonated_by"),
  },
  (table) => [index("session_userId_idx").on(table.userId)],
);

export const account = pgTable(
  "account",
  {
    id: text("id").primaryKey(),
    accountId: text("account_id").notNull(),
    providerId: text("provider_id").notNull(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    accessToken: text("access_token"),
    refreshToken: text("refresh_token"),
    idToken: text("id_token"),
    accessTokenExpiresAt: timestamp("access_token_expires_at", { withTimezone: true }),
    refreshTokenExpiresAt: timestamp("refresh_token_expires_at", { withTimezone: true }),
    scope: text("scope"),
    password: text("password"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .$onUpdate(() => /* @__PURE__ */ new Date())
      .notNull(),
  },
  (table) => [index("account_userId_idx").on(table.userId)],
);

export const verification = pgTable(
  "verification",
  {
    id: text("id").primaryKey(),
    identifier: text("identifier").notNull(),
    value: text("value").notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .$onUpdate(() => /* @__PURE__ */ new Date())
      .notNull(),
  },
  (table) => [index("verification_identifier_idx").on(table.identifier)],
);

export const userRelations = relations(user, ({ many }) => ({
  sessions: many(session),
  accounts: many(account),
}));

export const sessionRelations = relations(session, ({ one }) => ({
  user: one(user, {
    fields: [session.userId],
    references: [user.id],
  }),
}));

export const accountRelations = relations(account, ({ one }) => ({
  user: one(user, {
    fields: [account.userId],
    references: [user.id],
  }),
}));
