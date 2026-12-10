CREATE TABLE "code_prefixes" (
	"prefix" text PRIMARY KEY NOT NULL,
	"last_number" integer DEFAULT 0 NOT NULL,
	"center_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "code_prefixes_prefix_format_check" CHECK ("code_prefixes"."prefix" ~ '^[A-Z]{1,3}$'),
	CONSTRAINT "code_prefixes_last_number_check" CHECK ("code_prefixes"."last_number" BETWEEN 0 AND 999999)
);
--> statement-breakpoint
CREATE TABLE "card_batches" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"center_id" uuid NOT NULL,
	"first_number" integer NOT NULL,
	"last_number" integer NOT NULL,
	"count" integer NOT NULL,
	"note" text,
	"created_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "card_batches_id_center_unique" UNIQUE("id","center_id"),
	CONSTRAINT "card_batches_count_check" CHECK ("card_batches"."count" = "card_batches"."last_number" - "card_batches"."first_number" + 1),
	CONSTRAINT "card_batches_count_range_check" CHECK ("card_batches"."count" BETWEEN 1 AND 10000),
	CONSTRAINT "card_batches_range_check" CHECK ("card_batches"."first_number" >= 1 AND "card_batches"."last_number" <= 999999),
	CONSTRAINT "card_batches_note_check" CHECK ("card_batches"."note" IS NULL OR char_length(btrim("card_batches"."note")) BETWEEN 1 AND 60)
);
--> statement-breakpoint
CREATE TABLE "enrollments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"center_id" uuid NOT NULL,
	"student_id" uuid NOT NULL,
	"group_id" uuid NOT NULL,
	"start_date" date NOT NULL,
	"end_date" date,
	"monthly_fee_override" integer,
	"created_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "enrollments_dates_check" CHECK ("enrollments"."end_date" IS NULL OR "enrollments"."end_date" >= "enrollments"."start_date"),
	CONSTRAINT "enrollments_fee_override_check" CHECK ("enrollments"."monthly_fee_override" IS NULL OR "enrollments"."monthly_fee_override" >= 0)
);
--> statement-breakpoint
CREATE TABLE "parents" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"center_id" uuid NOT NULL,
	"name" text NOT NULL,
	"phone" text NOT NULL,
	"phone2" text,
	"user_id" text,
	"deleted_at" timestamp with time zone,
	"cleanup_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "parents_user_unique" UNIQUE("user_id"),
	CONSTRAINT "parents_id_center_unique" UNIQUE("id","center_id"),
	CONSTRAINT "parents_name_check" CHECK (char_length(btrim("parents"."name")) BETWEEN 1 AND 80),
	CONSTRAINT "parents_phone_check" CHECK ("parents"."phone" ~ '^[0-9]{8,15}$'),
	CONSTRAINT "parents_phone2_check" CHECK ("parents"."phone2" IS NULL OR "parents"."phone2" ~ '^[0-9]{8,15}$')
);
--> statement-breakpoint
CREATE TABLE "student_cards" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"center_id" uuid NOT NULL,
	"batch_id" uuid NOT NULL,
	"number" integer NOT NULL,
	"code" text NOT NULL,
	"status" text DEFAULT 'blank' NOT NULL,
	"retired_reason" text,
	"student_id" uuid,
	"assigned_at" timestamp with time zone,
	"retired_at" timestamp with time zone,
	CONSTRAINT "student_cards_code_unique" UNIQUE("code"),
	CONSTRAINT "student_cards_center_number_unique" UNIQUE("center_id","number"),
	CONSTRAINT "student_cards_status_check" CHECK ("student_cards"."status" IN ('blank', 'active', 'retired')),
	CONSTRAINT "student_cards_retired_reason_check" CHECK ("student_cards"."retired_reason" IS NULL OR "student_cards"."retired_reason" IN ('lost', 'term')),
	CONSTRAINT "student_cards_number_check" CHECK ("student_cards"."number" BETWEEN 1 AND 999999),
	CONSTRAINT "student_cards_code_check" CHECK ("student_cards"."code" ~ '^[A-Z]{1,3}-[0-9]{6}$'),
	CONSTRAINT "student_cards_blank_check" CHECK (("student_cards"."status" = 'blank') = ("student_cards"."student_id" IS NULL AND "student_cards"."assigned_at" IS NULL)),
	CONSTRAINT "student_cards_retired_check" CHECK (("student_cards"."status" = 'retired') = ("student_cards"."retired_reason" IS NOT NULL) AND ("student_cards"."status" = 'retired') = ("student_cards"."retired_at" IS NOT NULL)),
	CONSTRAINT "student_cards_active_check" CHECK ("student_cards"."status" <> 'active' OR "student_cards"."student_id" IS NOT NULL)
);
--> statement-breakpoint
CREATE TABLE "students" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"center_id" uuid NOT NULL,
	"code" text NOT NULL,
	"full_name" text NOT NULL,
	"level_id" uuid NOT NULL,
	"parent_id" uuid NOT NULL,
	"gender" text,
	"phone" text,
	"school" text,
	"address" text,
	"notes" text,
	"status" text DEFAULT 'active' NOT NULL,
	"deleted_at" timestamp with time zone,
	"user_id" text,
	"cleanup_id" uuid,
	"created_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "students_code_unique" UNIQUE("code"),
	CONSTRAINT "students_user_unique" UNIQUE("user_id"),
	CONSTRAINT "students_id_center_unique" UNIQUE("id","center_id"),
	CONSTRAINT "students_code_check" CHECK ("students"."code" ~ '^[A-Z]{1,3}-[0-9]{6}$'),
	CONSTRAINT "students_full_name_check" CHECK (char_length(btrim("students"."full_name")) BETWEEN 1 AND 80),
	CONSTRAINT "students_gender_check" CHECK ("students"."gender" IS NULL OR "students"."gender" IN ('male', 'female')),
	CONSTRAINT "students_phone_check" CHECK ("students"."phone" IS NULL OR "students"."phone" ~ '^[0-9]{8,15}$'),
	CONSTRAINT "students_text_check" CHECK (("students"."school" IS NULL OR char_length(btrim("students"."school")) BETWEEN 1 AND 80) AND ("students"."address" IS NULL OR char_length(btrim("students"."address")) BETWEEN 1 AND 160) AND ("students"."notes" IS NULL OR char_length(btrim("students"."notes")) BETWEEN 1 AND 500)),
	CONSTRAINT "students_status_check" CHECK ("students"."status" IN ('active', 'inactive'))
);
--> statement-breakpoint
CREATE TABLE "term_cleanups" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"center_id" uuid NOT NULL,
	"created_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"purge_after" timestamp with time zone NOT NULL,
	"undone_at" timestamp with time zone,
	"undone_by" text,
	"counts" jsonb DEFAULT '{}'::jsonb NOT NULL
);
--> statement-breakpoint
ALTER TABLE "code_prefixes" ADD CONSTRAINT "code_prefixes_center_id_centers_id_fk" FOREIGN KEY ("center_id") REFERENCES "public"."centers"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "card_batches" ADD CONSTRAINT "card_batches_center_id_centers_id_fk" FOREIGN KEY ("center_id") REFERENCES "public"."centers"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "card_batches" ADD CONSTRAINT "card_batches_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "enrollments" ADD CONSTRAINT "enrollments_center_id_centers_id_fk" FOREIGN KEY ("center_id") REFERENCES "public"."centers"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "enrollments" ADD CONSTRAINT "enrollments_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "enrollments" ADD CONSTRAINT "enrollments_student_fk" FOREIGN KEY ("student_id","center_id") REFERENCES "public"."students"("id","center_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "enrollments" ADD CONSTRAINT "enrollments_group_fk" FOREIGN KEY ("group_id","center_id") REFERENCES "public"."groups"("id","center_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "parents" ADD CONSTRAINT "parents_center_id_centers_id_fk" FOREIGN KEY ("center_id") REFERENCES "public"."centers"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "parents" ADD CONSTRAINT "parents_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "parents" ADD CONSTRAINT "parents_cleanup_id_term_cleanups_id_fk" FOREIGN KEY ("cleanup_id") REFERENCES "public"."term_cleanups"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "student_cards" ADD CONSTRAINT "student_cards_center_id_centers_id_fk" FOREIGN KEY ("center_id") REFERENCES "public"."centers"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "student_cards" ADD CONSTRAINT "student_cards_student_id_students_id_fk" FOREIGN KEY ("student_id") REFERENCES "public"."students"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "student_cards" ADD CONSTRAINT "student_cards_batch_fk" FOREIGN KEY ("batch_id","center_id") REFERENCES "public"."card_batches"("id","center_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "students" ADD CONSTRAINT "students_center_id_centers_id_fk" FOREIGN KEY ("center_id") REFERENCES "public"."centers"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "students" ADD CONSTRAINT "students_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "students" ADD CONSTRAINT "students_cleanup_id_term_cleanups_id_fk" FOREIGN KEY ("cleanup_id") REFERENCES "public"."term_cleanups"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "students" ADD CONSTRAINT "students_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "students" ADD CONSTRAINT "students_level_fk" FOREIGN KEY ("level_id","center_id") REFERENCES "public"."levels"("id","center_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "students" ADD CONSTRAINT "students_parent_fk" FOREIGN KEY ("parent_id","center_id") REFERENCES "public"."parents"("id","center_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "term_cleanups" ADD CONSTRAINT "term_cleanups_center_id_centers_id_fk" FOREIGN KEY ("center_id") REFERENCES "public"."centers"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "term_cleanups" ADD CONSTRAINT "term_cleanups_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "term_cleanups" ADD CONSTRAINT "term_cleanups_undone_by_user_id_fk" FOREIGN KEY ("undone_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "code_prefixes_center_idx" ON "code_prefixes" USING btree ("center_id");--> statement-breakpoint
CREATE INDEX "card_batches_center_idx" ON "card_batches" USING btree ("center_id");--> statement-breakpoint
CREATE UNIQUE INDEX "enrollments_one_open" ON "enrollments" USING btree ("student_id","group_id") WHERE end_date IS NULL;--> statement-breakpoint
CREATE INDEX "enrollments_student_idx" ON "enrollments" USING btree ("student_id");--> statement-breakpoint
CREATE INDEX "enrollments_group_idx" ON "enrollments" USING btree ("group_id");--> statement-breakpoint
CREATE INDEX "enrollments_center_idx" ON "enrollments" USING btree ("center_id");--> statement-breakpoint
CREATE UNIQUE INDEX "parents_center_phone_unique" ON "parents" USING btree ("center_id","phone") WHERE deleted_at IS NULL AND cleanup_id IS NULL;--> statement-breakpoint
CREATE INDEX "parents_center_idx" ON "parents" USING btree ("center_id");--> statement-breakpoint
CREATE INDEX "parents_cleanup_idx" ON "parents" USING btree ("cleanup_id");--> statement-breakpoint
CREATE UNIQUE INDEX "student_cards_one_active" ON "student_cards" USING btree ("student_id") WHERE status = 'active';--> statement-breakpoint
CREATE INDEX "student_cards_batch_idx" ON "student_cards" USING btree ("batch_id");--> statement-breakpoint
CREATE INDEX "student_cards_student_idx" ON "student_cards" USING btree ("student_id");--> statement-breakpoint
CREATE INDEX "students_center_idx" ON "students" USING btree ("center_id");--> statement-breakpoint
CREATE INDEX "students_parent_idx" ON "students" USING btree ("parent_id");--> statement-breakpoint
CREATE INDEX "students_level_idx" ON "students" USING btree ("level_id");--> statement-breakpoint
CREATE INDEX "students_cleanup_idx" ON "students" USING btree ("cleanup_id");--> statement-breakpoint
CREATE INDEX "term_cleanups_center_idx" ON "term_cleanups" USING btree ("center_id");--> statement-breakpoint
-- Hand-appended backfill (spec §3): every existing branch letter goes on the permanent list,
-- owned by its branch, with no card numbers issued yet.
INSERT INTO "code_prefixes" ("prefix", "center_id") SELECT "code_prefix", "id" FROM "centers" ON CONFLICT DO NOTHING;
