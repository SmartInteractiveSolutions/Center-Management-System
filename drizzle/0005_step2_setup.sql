CREATE TABLE "group_pauses" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"center_id" uuid NOT NULL,
	"group_id" uuid NOT NULL,
	"from_month" text NOT NULL,
	"to_month" text NOT NULL,
	"reason" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "group_pauses_month_format_check" CHECK ("group_pauses"."from_month" ~ '^[0-9]{4}-(0[1-9]|1[0-2])$' AND "group_pauses"."to_month" ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
	CONSTRAINT "group_pauses_order_check" CHECK ("group_pauses"."from_month" <= "group_pauses"."to_month")
);
--> statement-breakpoint
CREATE TABLE "groups" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"center_id" uuid NOT NULL,
	"level_id" uuid NOT NULL,
	"subject_id" uuid NOT NULL,
	"teacher_id" uuid NOT NULL,
	"room_id" uuid NOT NULL,
	"weekdays" smallint[] NOT NULL,
	"start_time" time NOT NULL,
	"end_time" time NOT NULL,
	"monthly_fee" integer NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"show_on_website" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "groups_id_center_unique" UNIQUE("id","center_id"),
	CONSTRAINT "groups_weekdays_check" CHECK (cardinality("groups"."weekdays") BETWEEN 1 AND 7 AND "groups"."weekdays" <@ '{0,1,2,3,4,5,6}'::smallint[]),
	CONSTRAINT "groups_time_check" CHECK ("groups"."end_time" > "groups"."start_time"),
	CONSTRAINT "groups_monthly_fee_check" CHECK ("groups"."monthly_fee" >= 0)
);
--> statement-breakpoint
CREATE TABLE "levels" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"center_id" uuid NOT NULL,
	"name" text NOT NULL,
	"name_en" text,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "levels_id_center_unique" UNIQUE("id","center_id"),
	CONSTRAINT "levels_center_name_unique" UNIQUE("center_id","name"),
	CONSTRAINT "levels_name_check" CHECK (char_length(btrim("levels"."name")) BETWEEN 1 AND 80),
	CONSTRAINT "levels_name_en_check" CHECK ("levels"."name_en" IS NULL OR char_length(btrim("levels"."name_en")) BETWEEN 1 AND 80)
);
--> statement-breakpoint
CREATE TABLE "rooms" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"center_id" uuid NOT NULL,
	"name" text NOT NULL,
	"capacity" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "rooms_id_center_unique" UNIQUE("id","center_id"),
	CONSTRAINT "rooms_center_name_unique" UNIQUE("center_id","name"),
	CONSTRAINT "rooms_name_check" CHECK (char_length(btrim("rooms"."name")) BETWEEN 1 AND 80),
	CONSTRAINT "rooms_capacity_check" CHECK ("rooms"."capacity" BETWEEN 1 AND 500)
);
--> statement-breakpoint
CREATE TABLE "subjects" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"center_id" uuid NOT NULL,
	"name" text NOT NULL,
	"name_en" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "subjects_id_center_unique" UNIQUE("id","center_id"),
	CONSTRAINT "subjects_center_name_unique" UNIQUE("center_id","name"),
	CONSTRAINT "subjects_name_check" CHECK (char_length(btrim("subjects"."name")) BETWEEN 1 AND 80),
	CONSTRAINT "subjects_name_en_check" CHECK ("subjects"."name_en" IS NULL OR char_length(btrim("subjects"."name_en")) BETWEEN 1 AND 80)
);
--> statement-breakpoint
CREATE TABLE "teacher_photos" (
	"teacher_id" uuid PRIMARY KEY NOT NULL,
	"center_id" uuid NOT NULL,
	"content_type" text NOT NULL,
	"bytes" "bytea" NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "teacher_photos_type_check" CHECK ("teacher_photos"."content_type" IN ('image/png','image/jpeg','image/webp')),
	CONSTRAINT "teacher_photos_size_check" CHECK (octet_length("teacher_photos"."bytes") BETWEEN 1 AND 2097152)
);
--> statement-breakpoint
CREATE TABLE "teacher_subjects" (
	"center_id" uuid NOT NULL,
	"teacher_id" uuid NOT NULL,
	"subject_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "teacher_subjects_teacher_id_subject_id_pk" PRIMARY KEY("teacher_id","subject_id")
);
--> statement-breakpoint
CREATE TABLE "teachers" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"center_id" uuid NOT NULL,
	"name" text NOT NULL,
	"name_en" text,
	"phone" text,
	"active" boolean DEFAULT true NOT NULL,
	"bio" text,
	"bio_en" text,
	"show_on_website" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "teachers_id_center_unique" UNIQUE("id","center_id"),
	CONSTRAINT "teachers_center_name_unique" UNIQUE("center_id","name"),
	CONSTRAINT "teachers_name_check" CHECK (char_length(btrim("teachers"."name")) BETWEEN 1 AND 80),
	CONSTRAINT "teachers_name_en_check" CHECK ("teachers"."name_en" IS NULL OR char_length(btrim("teachers"."name_en")) BETWEEN 1 AND 80),
	CONSTRAINT "teachers_bio_check" CHECK (("teachers"."bio" IS NULL OR char_length(btrim("teachers"."bio")) BETWEEN 1 AND 140) AND ("teachers"."bio_en" IS NULL OR char_length(btrim("teachers"."bio_en")) BETWEEN 1 AND 140))
);
--> statement-breakpoint
CREATE TABLE "activity_log" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"center_id" uuid,
	"user_id" text,
	"action" text NOT NULL,
	"entity" text NOT NULL,
	"entity_id" text,
	"details" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "centers" ADD COLUMN "name_en" text;--> statement-breakpoint
ALTER TABLE "centers" ADD COLUMN "address_en" text;--> statement-breakpoint
ALTER TABLE "centers" ADD COLUMN "map_url" text;--> statement-breakpoint
ALTER TABLE "centers" ADD COLUMN "deleted_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "centers" ADD COLUMN "deleted_by" text;--> statement-breakpoint
ALTER TABLE "centers" ADD COLUMN "purge_after" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "group_pauses" ADD CONSTRAINT "group_pauses_center_id_centers_id_fk" FOREIGN KEY ("center_id") REFERENCES "public"."centers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "group_pauses" ADD CONSTRAINT "group_pauses_group_fk" FOREIGN KEY ("group_id","center_id") REFERENCES "public"."groups"("id","center_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "groups" ADD CONSTRAINT "groups_center_id_centers_id_fk" FOREIGN KEY ("center_id") REFERENCES "public"."centers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "groups" ADD CONSTRAINT "groups_level_fk" FOREIGN KEY ("level_id","center_id") REFERENCES "public"."levels"("id","center_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "groups" ADD CONSTRAINT "groups_subject_fk" FOREIGN KEY ("subject_id","center_id") REFERENCES "public"."subjects"("id","center_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "groups" ADD CONSTRAINT "groups_teacher_fk" FOREIGN KEY ("teacher_id","center_id") REFERENCES "public"."teachers"("id","center_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "groups" ADD CONSTRAINT "groups_room_fk" FOREIGN KEY ("room_id","center_id") REFERENCES "public"."rooms"("id","center_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "levels" ADD CONSTRAINT "levels_center_id_centers_id_fk" FOREIGN KEY ("center_id") REFERENCES "public"."centers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rooms" ADD CONSTRAINT "rooms_center_id_centers_id_fk" FOREIGN KEY ("center_id") REFERENCES "public"."centers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "subjects" ADD CONSTRAINT "subjects_center_id_centers_id_fk" FOREIGN KEY ("center_id") REFERENCES "public"."centers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "teacher_photos" ADD CONSTRAINT "teacher_photos_center_id_centers_id_fk" FOREIGN KEY ("center_id") REFERENCES "public"."centers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "teacher_photos" ADD CONSTRAINT "teacher_photos_teacher_fk" FOREIGN KEY ("teacher_id","center_id") REFERENCES "public"."teachers"("id","center_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "teacher_subjects" ADD CONSTRAINT "teacher_subjects_center_id_centers_id_fk" FOREIGN KEY ("center_id") REFERENCES "public"."centers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "teacher_subjects" ADD CONSTRAINT "teacher_subjects_teacher_fk" FOREIGN KEY ("teacher_id","center_id") REFERENCES "public"."teachers"("id","center_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "teacher_subjects" ADD CONSTRAINT "teacher_subjects_subject_fk" FOREIGN KEY ("subject_id","center_id") REFERENCES "public"."subjects"("id","center_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "teachers" ADD CONSTRAINT "teachers_center_id_centers_id_fk" FOREIGN KEY ("center_id") REFERENCES "public"."centers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "activity_log" ADD CONSTRAINT "activity_log_center_id_centers_id_fk" FOREIGN KEY ("center_id") REFERENCES "public"."centers"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "activity_log" ADD CONSTRAINT "activity_log_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "group_pauses_group_idx" ON "group_pauses" USING btree ("group_id");--> statement-breakpoint
CREATE INDEX "groups_center_idx" ON "groups" USING btree ("center_id");--> statement-breakpoint
CREATE INDEX "groups_room_idx" ON "groups" USING btree ("room_id");--> statement-breakpoint
CREATE INDEX "activity_log_center_created_idx" ON "activity_log" USING btree ("center_id","created_at");--> statement-breakpoint
ALTER TABLE "centers" ADD CONSTRAINT "centers_deleted_by_user_id_fk" FOREIGN KEY ("deleted_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "centers" ADD CONSTRAINT "centers_code_format_check" CHECK ("centers"."code" ~ '^[a-z][a-z0-9-]{1,29}$');--> statement-breakpoint
ALTER TABLE "centers" ADD CONSTRAINT "centers_code_prefix_format_check" CHECK ("centers"."code_prefix" ~ '^[A-Z]{1,3}$');--> statement-breakpoint
ALTER TABLE "centers" ADD CONSTRAINT "centers_deleted_check" CHECK (("centers"."deleted_at" IS NULL) = ("centers"."purge_after" IS NULL));