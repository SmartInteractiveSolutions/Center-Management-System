import { sql } from "drizzle-orm";
import {
  check,
  foreignKey,
  index,
  integer,
  pgTable,
  text,
  timestamp,
  unique,
  uuid,
} from "drizzle-orm/pg-core";
import { user } from "./auth";
import { centers } from "./centers";

// Campaigns (spec 2026-12-13-campaigns-design): each branch sends WhatsApp messages through
// its own Hypersender instance. Every table has a `center_id` and sits in the branch registry
// (src/server/branches/registry.ts), children first.

export const CAMPAIGN_STATUSES = ["draft", "sending", "paused", "done", "cancelled"] as const;
export const CAMPAIGN_MEDIA_KINDS = ["image", "video", "file"] as const;
/**
 * Why a campaign paused itself: WhatsApp refused the token (or it can't be opened), the branch
 * has no connection, the branch was deleted, or WhatsApp refused 5 numbers in a row. Null for a
 * pause by hand, and cleared when the campaign resumes.
 */
export const CAMPAIGN_PAUSE_REASONS = ["whatsappAuth", "notConnected", "branchDeleted", "repeatedRefusals"] as const;
/**
 * A number's way through a campaign: `pending` → `sending` (claimed by the worker for one
 * send) → `queued` (handed to WhatsApp) → `sent` | `failed`; `skipped` when cancelled first.
 */
export const RECIPIENT_STATUSES = ["pending", "sending", "queued", "sent", "failed", "skipped"] as const;

export type CampaignStatus = (typeof CAMPAIGN_STATUSES)[number];
export type CampaignMediaKind = (typeof CAMPAIGN_MEDIA_KINDS)[number];
export type CampaignPauseReason = (typeof CAMPAIGN_PAUSE_REASONS)[number];
export type RecipientStatus = (typeof RECIPIENT_STATUSES)[number];

/**
 * A branch's Hypersender connection: one row per branch. The API token is stored sealed
 * (`sealSecret`, AES-256-GCM) and never leaves the server. `lease_until` lets one worker
 * at a time send for the branch.
 */
export const whatsappConnections = pgTable(
  "whatsapp_connections",
  {
    centerId: uuid("center_id")
      .primaryKey()
      .references(() => centers.id, { onDelete: "restrict" }),
    instanceId: text("instance_id").notNull(),
    tokenCipher: text("token_cipher").notNull(),
    perMinute: integer("per_minute").notNull().default(10),
    leaseUntil: timestamp("lease_until", { withTimezone: true }),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [check("whatsapp_connections_per_minute_check", sql`${t.perMinute} BETWEEN 1 AND 100`)],
);

/**
 * One WhatsApp campaign of a branch: a message for its recipients, with up to 5 attachments
 * (`campaign_attachments`). The `media_*` columns held the single attachment of the first
 * version; they are no longer read or written (migration 0013 copied them over).
 */
export const campaigns = pgTable(
  "campaigns",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    centerId: uuid("center_id")
      .notNull()
      .references(() => centers.id, { onDelete: "restrict" }),
    name: text("name").notNull(),
    message: text("message").notNull(),
    mediaUrl: text("media_url"),
    mediaKind: text("media_kind").$type<CampaignMediaKind>(),
    mediaMimetype: text("media_mimetype"),
    mediaName: text("media_name"),
    status: text("status").$type<CampaignStatus>().notNull().default("draft"),
    pausedReason: text("paused_reason").$type<CampaignPauseReason>(),
    createdBy: text("created_by").references(() => user.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    startedAt: timestamp("started_at", { withTimezone: true }),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
  },
  (t) => [
    unique("campaigns_id_center_unique").on(t.id, t.centerId),
    check("campaigns_name_check", sql`char_length(btrim(${t.name})) >= 1`),
    check("campaigns_message_check", sql`char_length(${t.message}) BETWEEN 1 AND 4000`),
    check(
      "campaigns_media_kind_check",
      sql`${t.mediaKind} IS NULL OR ${t.mediaKind} IN ('image', 'video', 'file')`,
    ),
    // An attachment is all four columns or none of them.
    check(
      "campaigns_media_check",
      sql`(${t.mediaUrl} IS NULL AND ${t.mediaKind} IS NULL AND ${t.mediaMimetype} IS NULL AND ${t.mediaName} IS NULL) OR (${t.mediaUrl} IS NOT NULL AND ${t.mediaKind} IS NOT NULL AND ${t.mediaMimetype} IS NOT NULL AND ${t.mediaName} IS NOT NULL)`,
    ),
    check(
      "campaigns_status_check",
      sql`${t.status} IN ('draft', 'sending', 'paused', 'done', 'cancelled')`,
    ),
    check(
      "campaigns_paused_reason_check",
      sql`${t.pausedReason} IS NULL OR ${t.pausedReason} IN ('whatsappAuth', 'notConnected', 'branchDeleted', 'repeatedRefusals')`,
    ),
    index("campaigns_center_created_idx").on(t.centerId, t.createdAt),
    index("campaigns_status_idx").on(t.status),
  ],
);

/**
 * One number of a campaign and how its message went. `position` is its place in the uploaded
 * list (sending follows it); `queued_at` is when it was handed to WhatsApp (the pace and the
 * give-up of one with no result read it); `sent_at` is when WhatsApp reported it sent; `last_checked_at` is
 * the last result lookup (the least recently checked are looked up first).
 */
export const campaignRecipients = pgTable(
  "campaign_recipients",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    campaignId: uuid("campaign_id").notNull(),
    centerId: uuid("center_id").notNull(),
    mobile: text("mobile").notNull(),
    name: text("name"),
    position: integer("position").notNull(),
    status: text("status").$type<RecipientStatus>().notNull().default("pending"),
    queuedUuid: text("queued_uuid"),
    error: text("error"),
    queuedAt: timestamp("queued_at", { withTimezone: true }),
    sentAt: timestamp("sent_at", { withTimezone: true }),
    lastCheckedAt: timestamp("last_checked_at", { withTimezone: true }),
    attempts: integer("attempts").notNull().default(0),
    /** The messages of this number already handed to WhatsApp (text or attachments); a resumed send starts here. */
    partsSent: integer("parts_sent").notNull().default(0),
  },
  (t) => [
    foreignKey({
      columns: [t.campaignId, t.centerId],
      foreignColumns: [campaigns.id, campaigns.centerId],
      name: "campaign_recipients_campaign_fk",
    }).onDelete("cascade"),
    unique("campaign_recipients_campaign_mobile_unique").on(t.campaignId, t.mobile),
    // Egyptian as 01XXXXXXXXX, or a number from abroad in E.164 (never +20).
    check(
      "campaign_recipients_mobile_check",
      sql`${t.mobile} ~ '^01[0125][0-9]{8}$' OR (${t.mobile} ~ '^\\+[1-9][0-9]{6,14}$' AND ${t.mobile} !~ '^\\+20')`,
    ),
    check(
      "campaign_recipients_status_check",
      sql`${t.status} IN ('pending', 'sending', 'queued', 'sent', 'failed', 'skipped')`,
    ),
    check("campaign_recipients_attempts_check", sql`${t.attempts} >= 0`),
    check("campaign_recipients_parts_sent_check", sql`${t.partsSent} >= 0`),
    index("campaign_recipients_campaign_status_position_idx").on(t.campaignId, t.status, t.position),
    index("campaign_recipients_center_idx").on(t.centerId),
    // The worker's pace: the branch's hand-offs in the last minute, newest first.
    index("campaign_recipients_center_queued_idx").on(t.centerId, t.queuedAt),
  ],
);

/**
 * A campaign's attachments, in sending order (`position` 0-4): the first goes with the message
 * as its caption, the others after it.
 */
export const campaignAttachments = pgTable(
  "campaign_attachments",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    campaignId: uuid("campaign_id").notNull(),
    centerId: uuid("center_id").notNull(),
    position: integer("position").notNull(),
    kind: text("kind").$type<CampaignMediaKind>().notNull(),
    url: text("url").notNull(),
    mimetype: text("mimetype").notNull(),
    fileName: text("file_name").notNull(),
  },
  (t) => [
    foreignKey({
      columns: [t.campaignId, t.centerId],
      foreignColumns: [campaigns.id, campaigns.centerId],
      name: "campaign_attachments_campaign_fk",
    }).onDelete("cascade"),
    unique("campaign_attachments_campaign_position_unique").on(t.campaignId, t.position),
    check("campaign_attachments_position_check", sql`${t.position} BETWEEN 0 AND 4`),
    check("campaign_attachments_kind_check", sql`${t.kind} IN ('image', 'video', 'file')`),
    index("campaign_attachments_center_idx").on(t.centerId),
  ],
);

/**
 * Every WhatsApp message a branch handed over (campaign parts and test sends alike), for the
 * pace: `per_minute` counts these. Rows older than an hour are cleared by the worker.
 */
export const campaignSends = pgTable(
  "campaign_sends",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    centerId: uuid("center_id")
      .notNull()
      .references(() => centers.id, { onDelete: "restrict" }),
    sentAt: timestamp("sent_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("campaign_sends_center_sent_idx").on(t.centerId, t.sentAt)],
);
