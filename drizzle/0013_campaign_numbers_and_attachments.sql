CREATE TABLE "campaign_attachments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"campaign_id" uuid NOT NULL,
	"center_id" uuid NOT NULL,
	"position" integer NOT NULL,
	"kind" text NOT NULL,
	"url" text NOT NULL,
	"mimetype" text NOT NULL,
	"file_name" text NOT NULL,
	CONSTRAINT "campaign_attachments_campaign_position_unique" UNIQUE("campaign_id","position"),
	CONSTRAINT "campaign_attachments_position_check" CHECK ("campaign_attachments"."position" BETWEEN 0 AND 4),
	CONSTRAINT "campaign_attachments_kind_check" CHECK ("campaign_attachments"."kind" IN ('image', 'video', 'file'))
);
--> statement-breakpoint
CREATE TABLE "campaign_sends" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"center_id" uuid NOT NULL,
	"sent_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "campaign_recipients" DROP CONSTRAINT "campaign_recipients_mobile_check";--> statement-breakpoint
ALTER TABLE "campaign_recipients" ADD COLUMN "parts_sent" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "campaign_attachments" ADD CONSTRAINT "campaign_attachments_campaign_fk" FOREIGN KEY ("campaign_id","center_id") REFERENCES "public"."campaigns"("id","center_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "campaign_sends" ADD CONSTRAINT "campaign_sends_center_id_centers_id_fk" FOREIGN KEY ("center_id") REFERENCES "public"."centers"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "campaign_attachments_center_idx" ON "campaign_attachments" USING btree ("center_id");--> statement-breakpoint
CREATE INDEX "campaign_sends_center_sent_idx" ON "campaign_sends" USING btree ("center_id","sent_at");--> statement-breakpoint
ALTER TABLE "campaign_recipients" ADD CONSTRAINT "campaign_recipients_parts_sent_check" CHECK ("campaign_recipients"."parts_sent" >= 0);--> statement-breakpoint
ALTER TABLE "campaign_recipients" ADD CONSTRAINT "campaign_recipients_mobile_check" CHECK ("campaign_recipients"."mobile" ~ '^01[0125][0-9]{8}$' OR ("campaign_recipients"."mobile" ~ '^\+[1-9][0-9]{6,14}$' AND "campaign_recipients"."mobile" !~ '^\+20'));--> statement-breakpoint
-- The first version's single attachment, moved to its own table (its columns stay, unused).
INSERT INTO "campaign_attachments" ("campaign_id", "center_id", "position", "kind", "url", "mimetype", "file_name") SELECT "id", "center_id", 0, "media_kind", "media_url", "media_mimetype", "media_name" FROM "campaigns" WHERE "media_url" IS NOT NULL;