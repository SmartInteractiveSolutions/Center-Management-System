CREATE TABLE "campaign_recipients" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"campaign_id" uuid NOT NULL,
	"center_id" uuid NOT NULL,
	"mobile" text NOT NULL,
	"name" text,
	"position" integer NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"queued_uuid" text,
	"error" text,
	"queued_at" timestamp with time zone,
	"sent_at" timestamp with time zone,
	"last_checked_at" timestamp with time zone,
	"attempts" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "campaign_recipients_campaign_mobile_unique" UNIQUE("campaign_id","mobile"),
	CONSTRAINT "campaign_recipients_mobile_check" CHECK ("campaign_recipients"."mobile" ~ '^01[0125][0-9]{8}$'),
	CONSTRAINT "campaign_recipients_status_check" CHECK ("campaign_recipients"."status" IN ('pending', 'sending', 'queued', 'sent', 'failed', 'skipped')),
	CONSTRAINT "campaign_recipients_attempts_check" CHECK ("campaign_recipients"."attempts" >= 0)
);
--> statement-breakpoint
CREATE TABLE "campaigns" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"center_id" uuid NOT NULL,
	"name" text NOT NULL,
	"message" text NOT NULL,
	"media_url" text,
	"media_kind" text,
	"media_mimetype" text,
	"media_name" text,
	"status" text DEFAULT 'draft' NOT NULL,
	"created_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"started_at" timestamp with time zone,
	"finished_at" timestamp with time zone,
	CONSTRAINT "campaigns_id_center_unique" UNIQUE("id","center_id"),
	CONSTRAINT "campaigns_name_check" CHECK (char_length(btrim("campaigns"."name")) >= 1),
	CONSTRAINT "campaigns_message_check" CHECK (char_length("campaigns"."message") BETWEEN 1 AND 4000),
	CONSTRAINT "campaigns_media_kind_check" CHECK ("campaigns"."media_kind" IS NULL OR "campaigns"."media_kind" IN ('image', 'video', 'file')),
	CONSTRAINT "campaigns_media_check" CHECK (("campaigns"."media_url" IS NULL AND "campaigns"."media_kind" IS NULL AND "campaigns"."media_mimetype" IS NULL AND "campaigns"."media_name" IS NULL) OR ("campaigns"."media_url" IS NOT NULL AND "campaigns"."media_kind" IS NOT NULL AND "campaigns"."media_mimetype" IS NOT NULL AND "campaigns"."media_name" IS NOT NULL)),
	CONSTRAINT "campaigns_status_check" CHECK ("campaigns"."status" IN ('draft', 'sending', 'paused', 'done', 'cancelled'))
);
--> statement-breakpoint
CREATE TABLE "whatsapp_connections" (
	"center_id" uuid PRIMARY KEY NOT NULL,
	"instance_id" text NOT NULL,
	"token_cipher" text NOT NULL,
	"per_minute" integer DEFAULT 10 NOT NULL,
	"lease_until" timestamp with time zone,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "whatsapp_connections_per_minute_check" CHECK ("whatsapp_connections"."per_minute" BETWEEN 1 AND 100)
);
--> statement-breakpoint
ALTER TABLE "campaign_recipients" ADD CONSTRAINT "campaign_recipients_campaign_fk" FOREIGN KEY ("campaign_id","center_id") REFERENCES "public"."campaigns"("id","center_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "campaigns" ADD CONSTRAINT "campaigns_center_id_centers_id_fk" FOREIGN KEY ("center_id") REFERENCES "public"."centers"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "campaigns" ADD CONSTRAINT "campaigns_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "whatsapp_connections" ADD CONSTRAINT "whatsapp_connections_center_id_centers_id_fk" FOREIGN KEY ("center_id") REFERENCES "public"."centers"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "campaign_recipients_campaign_status_position_idx" ON "campaign_recipients" USING btree ("campaign_id","status","position");--> statement-breakpoint
CREATE INDEX "campaign_recipients_center_idx" ON "campaign_recipients" USING btree ("center_id");--> statement-breakpoint
CREATE INDEX "campaigns_center_created_idx" ON "campaigns" USING btree ("center_id","created_at");--> statement-breakpoint
CREATE INDEX "campaigns_status_idx" ON "campaigns" USING btree ("status");