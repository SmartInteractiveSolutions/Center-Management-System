CREATE TABLE "exams" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"center_id" uuid NOT NULL,
	"group_id" uuid NOT NULL,
	"title" text NOT NULL,
	"date" date NOT NULL,
	"max_score" numeric(6, 2) NOT NULL,
	"created_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "exams_id_center_unique" UNIQUE("id","center_id"),
	CONSTRAINT "exams_max_score_check" CHECK ("exams"."max_score" > 0)
);
--> statement-breakpoint
CREATE TABLE "grades" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"center_id" uuid NOT NULL,
	"exam_id" uuid NOT NULL,
	"student_id" uuid NOT NULL,
	"score" numeric(6, 2),
	"absent" boolean DEFAULT false NOT NULL,
	"graded_by" text,
	"graded_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "grades_exam_student_unique" UNIQUE("exam_id","student_id"),
	CONSTRAINT "grades_score_check" CHECK (("grades"."absent" AND "grades"."score" IS NULL) OR (NOT "grades"."absent" AND "grades"."score" IS NOT NULL AND "grades"."score" >= 0))
);
--> statement-breakpoint
ALTER TABLE "exams" ADD CONSTRAINT "exams_center_id_centers_id_fk" FOREIGN KEY ("center_id") REFERENCES "public"."centers"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "exams" ADD CONSTRAINT "exams_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "exams" ADD CONSTRAINT "exams_group_fk" FOREIGN KEY ("group_id","center_id") REFERENCES "public"."groups"("id","center_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "grades" ADD CONSTRAINT "grades_center_id_centers_id_fk" FOREIGN KEY ("center_id") REFERENCES "public"."centers"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "grades" ADD CONSTRAINT "grades_graded_by_user_id_fk" FOREIGN KEY ("graded_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "grades" ADD CONSTRAINT "grades_exam_fk" FOREIGN KEY ("exam_id","center_id") REFERENCES "public"."exams"("id","center_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "grades" ADD CONSTRAINT "grades_student_fk" FOREIGN KEY ("student_id","center_id") REFERENCES "public"."students"("id","center_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "exams_group_idx" ON "exams" USING btree ("group_id","date");--> statement-breakpoint
CREATE INDEX "exams_center_idx" ON "exams" USING btree ("center_id","date");--> statement-breakpoint
CREATE INDEX "grades_student_idx" ON "grades" USING btree ("student_id");--> statement-breakpoint
CREATE INDEX "grades_center_idx" ON "grades" USING btree ("center_id");