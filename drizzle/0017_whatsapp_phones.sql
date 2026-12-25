CREATE TABLE "campaign_phones" (
	"campaign_id" uuid NOT NULL,
	"phone_id" uuid NOT NULL,
	"center_id" uuid NOT NULL,
	CONSTRAINT "campaign_phones_campaign_id_phone_id_pk" PRIMARY KEY("campaign_id","phone_id")
);
--> statement-breakpoint
CREATE TABLE "phone_sends" (
	"id" uuid PRIMARY KEY NOT NULL,
	"center_id" uuid NOT NULL,
	"phone_id" uuid NOT NULL,
	"messages" integer NOT NULL,
	"at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "whatsapp_phones" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"center_id" uuid NOT NULL,
	"sender_id" uuid,
	"label" text NOT NULL,
	"mobile" text,
	"state" text DEFAULT 'unlinked' NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"stop_reason" text,
	"per_day" integer DEFAULT 100 NOT NULL,
	"per_minute" integer DEFAULT 4 NOT NULL,
	"from_minute" integer DEFAULT 540 NOT NULL,
	"to_minute" integer DEFAULT 1260 NOT NULL,
	"qr" text,
	"link_until" timestamp with time zone,
	"duplicate" boolean DEFAULT false NOT NULL,
	"next_at" timestamp with time zone,
	"refusals" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "whatsapp_phones_mobile_unique" UNIQUE("mobile"),
	CONSTRAINT "whatsapp_phones_id_center_unique" UNIQUE("id","center_id"),
	CONSTRAINT "whatsapp_phones_label_check" CHECK (char_length(btrim("whatsapp_phones"."label")) >= 1),
	CONSTRAINT "whatsapp_phones_state_check" CHECK ("whatsapp_phones"."state" IN ('linking', 'connected', 'offline', 'unlinked')),
	CONSTRAINT "whatsapp_phones_stop_reason_check" CHECK ("whatsapp_phones"."stop_reason" IS NULL OR "whatsapp_phones"."stop_reason" IN ('refused', 'restricted')),
	CONSTRAINT "whatsapp_phones_per_day_check" CHECK ("whatsapp_phones"."per_day" BETWEEN 5 AND 1000),
	CONSTRAINT "whatsapp_phones_per_minute_check" CHECK ("whatsapp_phones"."per_minute" BETWEEN 1 AND 20),
	CONSTRAINT "whatsapp_phones_hours_check" CHECK ("whatsapp_phones"."from_minute" >= 0 AND "whatsapp_phones"."to_minute" <= 1440 AND "whatsapp_phones"."from_minute" < "whatsapp_phones"."to_minute")
);
--> statement-breakpoint
CREATE TABLE "whatsapp_senders" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"token_hash" text NOT NULL,
	"app_version" text,
	"last_seen_at" timestamp with time zone,
	"last_turn" bigint DEFAULT 0 NOT NULL,
	"created_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "whatsapp_senders_token_hash_unique" UNIQUE("token_hash")
);
--> statement-breakpoint
CREATE TABLE "whatsapp_tests" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"center_id" uuid NOT NULL,
	"mobile" text NOT NULL,
	"message" text NOT NULL,
	"attachments" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"phone_id" uuid,
	"claim" uuid,
	"error" text,
	"created_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "whatsapp_tests_status_check" CHECK ("whatsapp_tests"."status" IN ('pending', 'sending', 'sent', 'failed'))
);
--> statement-breakpoint
ALTER TABLE "campaigns" DROP CONSTRAINT "campaigns_paused_reason_check";--> statement-breakpoint
ALTER TABLE "campaign_recipients" ADD COLUMN "phone_id" uuid;--> statement-breakpoint
ALTER TABLE "campaigns" ADD COLUMN "all_phones" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "campaign_phones" ADD CONSTRAINT "campaign_phones_campaign_fk" FOREIGN KEY ("campaign_id","center_id") REFERENCES "public"."campaigns"("id","center_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "campaign_phones" ADD CONSTRAINT "campaign_phones_phone_fk" FOREIGN KEY ("phone_id","center_id") REFERENCES "public"."whatsapp_phones"("id","center_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "phone_sends" ADD CONSTRAINT "phone_sends_center_id_centers_id_fk" FOREIGN KEY ("center_id") REFERENCES "public"."centers"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "phone_sends" ADD CONSTRAINT "phone_sends_phone_id_whatsapp_phones_id_fk" FOREIGN KEY ("phone_id") REFERENCES "public"."whatsapp_phones"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "whatsapp_phones" ADD CONSTRAINT "whatsapp_phones_center_id_centers_id_fk" FOREIGN KEY ("center_id") REFERENCES "public"."centers"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "whatsapp_phones" ADD CONSTRAINT "whatsapp_phones_sender_id_whatsapp_senders_id_fk" FOREIGN KEY ("sender_id") REFERENCES "public"."whatsapp_senders"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "whatsapp_senders" ADD CONSTRAINT "whatsapp_senders_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "whatsapp_tests" ADD CONSTRAINT "whatsapp_tests_center_id_centers_id_fk" FOREIGN KEY ("center_id") REFERENCES "public"."centers"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "whatsapp_tests" ADD CONSTRAINT "whatsapp_tests_phone_id_whatsapp_phones_id_fk" FOREIGN KEY ("phone_id") REFERENCES "public"."whatsapp_phones"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "whatsapp_tests" ADD CONSTRAINT "whatsapp_tests_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "campaign_phones_center_idx" ON "campaign_phones" USING btree ("center_id");--> statement-breakpoint
CREATE INDEX "phone_sends_phone_at_idx" ON "phone_sends" USING btree ("phone_id","at");--> statement-breakpoint
CREATE INDEX "phone_sends_center_idx" ON "phone_sends" USING btree ("center_id");--> statement-breakpoint
CREATE INDEX "whatsapp_phones_center_idx" ON "whatsapp_phones" USING btree ("center_id");--> statement-breakpoint
CREATE INDEX "whatsapp_phones_sender_idx" ON "whatsapp_phones" USING btree ("sender_id");--> statement-breakpoint
CREATE INDEX "whatsapp_tests_center_idx" ON "whatsapp_tests" USING btree ("center_id","status");--> statement-breakpoint
ALTER TABLE "campaigns" ADD CONSTRAINT "campaigns_paused_reason_check" CHECK ("campaigns"."paused_reason" IS NULL OR "campaigns"."paused_reason" IN ('whatsappAuth', 'notConnected', 'branchDeleted', 'repeatedRefusals', 'fileFailed'));