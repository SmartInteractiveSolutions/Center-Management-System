CREATE TABLE "charges" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"center_id" uuid NOT NULL,
	"student_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"enrollment_id" uuid,
	"period" text,
	"requirement_id" uuid,
	"amount" integer NOT NULL,
	"adjusted" boolean DEFAULT false NOT NULL,
	"due_date" date NOT NULL,
	"waived_at" timestamp with time zone,
	"waived_by" text,
	"waive_reason" text,
	"created_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "charges_id_center_unique" UNIQUE("id","center_id"),
	CONSTRAINT "charges_enrollment_period_unique" UNIQUE("enrollment_id","period"),
	CONSTRAINT "charges_requirement_student_unique" UNIQUE("requirement_id","student_id"),
	CONSTRAINT "charges_amount_check" CHECK ("charges"."amount" > 0),
	CONSTRAINT "charges_kind_check" CHECK (("charges"."kind" = 'monthly' AND "charges"."enrollment_id" IS NOT NULL AND "charges"."period" IS NOT NULL AND "charges"."requirement_id" IS NULL)
        OR ("charges"."kind" = 'requirement' AND "charges"."requirement_id" IS NOT NULL AND "charges"."enrollment_id" IS NULL AND "charges"."period" IS NULL)),
	CONSTRAINT "charges_period_format_check" CHECK ("charges"."period" IS NULL OR "charges"."period" ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
	CONSTRAINT "charges_waived_check" CHECK (("charges"."waived_at" IS NULL AND "charges"."waived_by" IS NULL AND "charges"."waive_reason" IS NULL)
        OR ("charges"."waived_at" IS NOT NULL AND "charges"."waive_reason" IS NOT NULL))
);
--> statement-breakpoint
CREATE TABLE "payment_allocations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"center_id" uuid NOT NULL,
	"payment_id" uuid NOT NULL,
	"charge_id" uuid NOT NULL,
	"amount" integer NOT NULL,
	"on_receipt" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "payment_allocations_amount_check" CHECK ("payment_allocations"."amount" > 0)
);
--> statement-breakpoint
CREATE TABLE "payment_requirement_students" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"center_id" uuid NOT NULL,
	"requirement_id" uuid NOT NULL,
	"student_id" uuid NOT NULL,
	CONSTRAINT "payment_requirement_students_unique" UNIQUE("requirement_id","student_id")
);
--> statement-breakpoint
CREATE TABLE "payment_requirements" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"center_id" uuid NOT NULL,
	"title" text NOT NULL,
	"amount" integer NOT NULL,
	"optional" boolean DEFAULT false NOT NULL,
	"target" text NOT NULL,
	"group_id" uuid,
	"level_id" uuid,
	"due_date" date NOT NULL,
	"created_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "payment_requirements_id_center_unique" UNIQUE("id","center_id"),
	CONSTRAINT "payment_requirements_amount_check" CHECK ("payment_requirements"."amount" > 0),
	CONSTRAINT "payment_requirements_target_value_check" CHECK ("payment_requirements"."target" IN ('group', 'level', 'students')),
	CONSTRAINT "payment_requirements_target_check" CHECK (("payment_requirements"."target" = 'group' AND "payment_requirements"."group_id" IS NOT NULL AND "payment_requirements"."level_id" IS NULL)
        OR ("payment_requirements"."target" = 'level' AND "payment_requirements"."level_id" IS NOT NULL AND "payment_requirements"."group_id" IS NULL)
        OR ("payment_requirements"."target" = 'students' AND "payment_requirements"."group_id" IS NULL AND "payment_requirements"."level_id" IS NULL))
);
--> statement-breakpoint
CREATE TABLE "payments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"center_id" uuid NOT NULL,
	"student_id" uuid NOT NULL,
	"receipt_no" integer NOT NULL,
	"amount" integer NOT NULL,
	"received_by" text,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL,
	"note" text,
	"voided_at" timestamp with time zone,
	"voided_by" text,
	"void_reason" text,
	"owes_after" integer NOT NULL,
	"credit_after" integer NOT NULL,
	CONSTRAINT "payments_id_center_unique" UNIQUE("id","center_id"),
	CONSTRAINT "payments_center_receipt_unique" UNIQUE("center_id","receipt_no"),
	CONSTRAINT "payments_amount_check" CHECK ("payments"."amount" > 0),
	CONSTRAINT "payments_owes_after_check" CHECK ("payments"."owes_after" >= 0),
	CONSTRAINT "payments_credit_after_check" CHECK ("payments"."credit_after" >= 0),
	CONSTRAINT "payments_voided_check" CHECK (("payments"."voided_at" IS NULL AND "payments"."voided_by" IS NULL AND "payments"."void_reason" IS NULL)
        OR ("payments"."voided_at" IS NOT NULL AND "payments"."void_reason" IS NOT NULL))
);
--> statement-breakpoint
CREATE TABLE "receipt_counters" (
	"center_id" uuid PRIMARY KEY NOT NULL,
	"last_no" integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE "refunds" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"center_id" uuid NOT NULL,
	"student_id" uuid NOT NULL,
	"amount" integer NOT NULL,
	"reason" text NOT NULL,
	"refunded_by" text,
	"refunded_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "refunds_amount_check" CHECK ("refunds"."amount" > 0)
);
--> statement-breakpoint
ALTER TABLE "centers" ADD COLUMN "fees_from" text;--> statement-breakpoint
ALTER TABLE "enrollments" ADD CONSTRAINT "enrollments_id_center_unique" UNIQUE("id","center_id");--> statement-breakpoint
ALTER TABLE "charges" ADD CONSTRAINT "charges_center_id_centers_id_fk" FOREIGN KEY ("center_id") REFERENCES "public"."centers"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "charges" ADD CONSTRAINT "charges_waived_by_user_id_fk" FOREIGN KEY ("waived_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "charges" ADD CONSTRAINT "charges_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "charges" ADD CONSTRAINT "charges_student_fk" FOREIGN KEY ("student_id","center_id") REFERENCES "public"."students"("id","center_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "charges" ADD CONSTRAINT "charges_enrollment_fk" FOREIGN KEY ("enrollment_id","center_id") REFERENCES "public"."enrollments"("id","center_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "charges" ADD CONSTRAINT "charges_requirement_fk" FOREIGN KEY ("requirement_id","center_id") REFERENCES "public"."payment_requirements"("id","center_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_allocations" ADD CONSTRAINT "payment_allocations_center_id_centers_id_fk" FOREIGN KEY ("center_id") REFERENCES "public"."centers"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_allocations" ADD CONSTRAINT "payment_allocations_payment_fk" FOREIGN KEY ("payment_id","center_id") REFERENCES "public"."payments"("id","center_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_allocations" ADD CONSTRAINT "payment_allocations_charge_fk" FOREIGN KEY ("charge_id","center_id") REFERENCES "public"."charges"("id","center_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_requirement_students" ADD CONSTRAINT "payment_requirement_students_center_id_centers_id_fk" FOREIGN KEY ("center_id") REFERENCES "public"."centers"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_requirement_students" ADD CONSTRAINT "payment_requirement_students_requirement_fk" FOREIGN KEY ("requirement_id","center_id") REFERENCES "public"."payment_requirements"("id","center_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_requirement_students" ADD CONSTRAINT "payment_requirement_students_student_fk" FOREIGN KEY ("student_id","center_id") REFERENCES "public"."students"("id","center_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_requirements" ADD CONSTRAINT "payment_requirements_center_id_centers_id_fk" FOREIGN KEY ("center_id") REFERENCES "public"."centers"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_requirements" ADD CONSTRAINT "payment_requirements_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_requirements" ADD CONSTRAINT "payment_requirements_group_fk" FOREIGN KEY ("group_id","center_id") REFERENCES "public"."groups"("id","center_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_requirements" ADD CONSTRAINT "payment_requirements_level_fk" FOREIGN KEY ("level_id","center_id") REFERENCES "public"."levels"("id","center_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_center_id_centers_id_fk" FOREIGN KEY ("center_id") REFERENCES "public"."centers"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_received_by_user_id_fk" FOREIGN KEY ("received_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_voided_by_user_id_fk" FOREIGN KEY ("voided_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_student_fk" FOREIGN KEY ("student_id","center_id") REFERENCES "public"."students"("id","center_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "receipt_counters" ADD CONSTRAINT "receipt_counters_center_id_centers_id_fk" FOREIGN KEY ("center_id") REFERENCES "public"."centers"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "refunds" ADD CONSTRAINT "refunds_center_id_centers_id_fk" FOREIGN KEY ("center_id") REFERENCES "public"."centers"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "refunds" ADD CONSTRAINT "refunds_refunded_by_user_id_fk" FOREIGN KEY ("refunded_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "refunds" ADD CONSTRAINT "refunds_student_fk" FOREIGN KEY ("student_id","center_id") REFERENCES "public"."students"("id","center_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "charges_student_idx" ON "charges" USING btree ("student_id");--> statement-breakpoint
CREATE INDEX "charges_center_due_idx" ON "charges" USING btree ("center_id","due_date");--> statement-breakpoint
CREATE INDEX "payment_allocations_payment_idx" ON "payment_allocations" USING btree ("payment_id");--> statement-breakpoint
CREATE INDEX "payment_allocations_charge_idx" ON "payment_allocations" USING btree ("charge_id");--> statement-breakpoint
CREATE INDEX "payment_allocations_center_idx" ON "payment_allocations" USING btree ("center_id");--> statement-breakpoint
CREATE INDEX "payment_requirement_students_student_idx" ON "payment_requirement_students" USING btree ("student_id");--> statement-breakpoint
CREATE INDEX "payment_requirement_students_center_idx" ON "payment_requirement_students" USING btree ("center_id");--> statement-breakpoint
CREATE INDEX "payment_requirements_center_idx" ON "payment_requirements" USING btree ("center_id");--> statement-breakpoint
CREATE INDEX "payments_student_idx" ON "payments" USING btree ("student_id");--> statement-breakpoint
CREATE INDEX "payments_center_received_idx" ON "payments" USING btree ("center_id","received_at");--> statement-breakpoint
CREATE INDEX "refunds_student_idx" ON "refunds" USING btree ("student_id");--> statement-breakpoint
CREATE INDEX "refunds_center_idx" ON "refunds" USING btree ("center_id");--> statement-breakpoint
ALTER TABLE "centers" ADD CONSTRAINT "centers_fees_from_format_check" CHECK ("centers"."fees_from" ~ '^[0-9]{4}-(0[1-9]|1[0-2])$');