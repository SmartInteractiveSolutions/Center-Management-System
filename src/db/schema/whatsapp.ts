import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  check,
  foreignKey,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uuid,
} from "drizzle-orm/pg-core";
import { user } from "./auth";
import { campaigns, type CampaignMediaKind } from "./campaigns";
import { centers } from "./centers";

// The centre's own WhatsApp phones. A phone is linked (by QR code, like WhatsApp Web) to the
// Saqr desktop app on one computer, the "sender". The sender asks this server for the next
// message each phone may send, and reports what became of it (src/server/whatsapp/sender.ts).

const at = (name: string) => timestamp(name, { withTimezone: true });

/**
 * `linking`: waiting for its QR code to be scanned. `connected` / `offline`: linked, and whether
 * it reaches WhatsApp now. `unlinked`: not linked (never was, or it was logged out).
 */
export const PHONE_STATES = ["linking", "connected", "offline", "unlinked"] as const;
export type PhoneState = (typeof PHONE_STATES)[number];

/** Why a phone was stopped by itself: WhatsApp refused several of its messages in a row. */
export const PHONE_STOP_REASONS = ["refused", "restricted"] as const;
export type PhoneStopReason = (typeof PHONE_STOP_REASONS)[number];

/** A computer running the desktop app that keeps phones connected. Only a hash of its key is kept. */
export const whatsappSenders = pgTable("whatsapp_senders", {
  id: uuid("id").primaryKey().defaultRandom(),
  name: text("name").notNull(),
  tokenHash: text("token_hash").notNull().unique(),
  appVersion: text("app_version"),
  lastSeenAt: at("last_seen_at"),
  /** The number of its latest check-in: one held up on the way must not undo a newer one's. */
  lastTurn: bigint("last_turn", { mode: "number" }).notNull().default(0),
  createdBy: text("created_by").references(() => user.id, { onDelete: "set null" }),
  createdAt: at("created_at").notNull().defaultNow(),
});

/** A WhatsApp number a branch sends from, with its own limits. */
export const whatsappPhones = pgTable(
  "whatsapp_phones",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    centerId: uuid("center_id")
      .notNull()
      .references(() => centers.id, { onDelete: "restrict" }),
    /** The computer that keeps it connected; null once that computer is removed. */
    senderId: uuid("sender_id").references(() => whatsappSenders.id, { onDelete: "set null" }),
    label: text("label").notNull(),
    /** Its number as digits with the country code, known once it is linked. */
    mobile: text("mobile").unique(),
    state: text("state").$type<PhoneState>().notNull().default("unlinked"),
    /** Off: it stays linked but sends nothing. */
    enabled: boolean("enabled").notNull().default(true),
    stopReason: text("stop_reason").$type<PhoneStopReason>(),
    /** Limits: messages a Cairo day, messages a minute, and the hours it sends in (minutes of the day). */
    perDay: integer("per_day").notNull().default(100),
    perMinute: integer("per_minute").notNull().default(4),
    fromMinute: integer("from_minute").notNull().default(540),
    toMinute: integer("to_minute").notNull().default(1260),
    /** The QR code to scan, only while linking. */
    qr: text("qr"),
    linkUntil: at("link_until"),
    /** Set when linking was refused because the number is already linked as another phone. */
    duplicate: boolean("duplicate").notNull().default(false),
    /** Its next message may go from then on (the pace). */
    nextAt: at("next_at"),
    /** Refusals in a row. */
    refusals: integer("refusals").notNull().default(0),
    createdAt: at("created_at").notNull().defaultNow(),
  },
  (t) => [
    unique("whatsapp_phones_id_center_unique").on(t.id, t.centerId),
    check("whatsapp_phones_label_check", sql`char_length(btrim(${t.label})) >= 1`),
    check("whatsapp_phones_state_check", sql`${t.state} IN ('linking', 'connected', 'offline', 'unlinked')`),
    check(
      "whatsapp_phones_stop_reason_check",
      sql`${t.stopReason} IS NULL OR ${t.stopReason} IN ('refused', 'restricted')`,
    ),
    check("whatsapp_phones_per_day_check", sql`${t.perDay} BETWEEN 5 AND 1000`),
    check("whatsapp_phones_per_minute_check", sql`${t.perMinute} BETWEEN 1 AND 20`),
    check(
      "whatsapp_phones_hours_check",
      sql`${t.fromMinute} >= 0 AND ${t.toMinute} <= 1440 AND ${t.fromMinute} < ${t.toMinute}`,
    ),
    index("whatsapp_phones_center_idx").on(t.centerId),
    index("whatsapp_phones_sender_idx").on(t.senderId),
  ],
);

/** The phones a campaign may use, when it doesn't use all the branch's (`campaigns.all_phones`). */
export const campaignPhones = pgTable(
  "campaign_phones",
  {
    campaignId: uuid("campaign_id").notNull(),
    phoneId: uuid("phone_id").notNull(),
    centerId: uuid("center_id").notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.campaignId, t.phoneId] }),
    foreignKey({
      columns: [t.campaignId, t.centerId],
      foreignColumns: [campaigns.id, campaigns.centerId],
      name: "campaign_phones_campaign_fk",
    }).onDelete("cascade"),
    foreignKey({
      columns: [t.phoneId, t.centerId],
      foreignColumns: [whatsappPhones.id, whatsappPhones.centerId],
      name: "campaign_phones_phone_fk",
    }).onDelete("cascade"),
    index("campaign_phones_center_idx").on(t.centerId),
  ],
);

/**
 * Every hand-over to a phone, campaign numbers and tests alike: `messages` counts toward the
 * phone's day. The id is the claim the phone reports back on.
 */
export const phoneSends = pgTable(
  "phone_sends",
  {
    id: uuid("id").primaryKey(),
    centerId: uuid("center_id")
      .notNull()
      .references(() => centers.id, { onDelete: "restrict" }),
    phoneId: uuid("phone_id")
      .notNull()
      .references(() => whatsappPhones.id, { onDelete: "cascade" }),
    messages: integer("messages").notNull(),
    at: at("at").notNull(),
  },
  (t) => [
    index("phone_sends_phone_at_idx").on(t.phoneId, t.at),
    index("phone_sends_center_idx").on(t.centerId),
  ],
);

export const TEST_STATUSES = ["pending", "sending", "sent", "failed"] as const;
export type TestStatus = (typeof TEST_STATUSES)[number];
export type TestAttachment = { url: string; kind: CampaignMediaKind; mimetype: string; fileName: string };

/** A "send a test" from the campaign builder, waiting for a phone; cleared after a day. */
export const whatsappTests = pgTable(
  "whatsapp_tests",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    centerId: uuid("center_id")
      .notNull()
      .references(() => centers.id, { onDelete: "restrict" }),
    mobile: text("mobile").notNull(),
    message: text("message").notNull(),
    attachments: jsonb("attachments").$type<TestAttachment[]>().notNull().default([]),
    status: text("status").$type<TestStatus>().notNull().default("pending"),
    phoneId: uuid("phone_id").references(() => whatsappPhones.id, { onDelete: "set null" }),
    claim: uuid("claim"),
    error: text("error"),
    createdBy: text("created_by").references(() => user.id, { onDelete: "set null" }),
    createdAt: at("created_at").notNull().defaultNow(),
  },
  (t) => [
    check("whatsapp_tests_status_check", sql`${t.status} IN ('pending', 'sending', 'sent', 'failed')`),
    index("whatsapp_tests_center_idx").on(t.centerId, t.status),
  ],
);
