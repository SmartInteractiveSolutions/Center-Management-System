ALTER TABLE "user" DROP CONSTRAINT "user_owner_center_check";--> statement-breakpoint
ALTER TABLE "user" DROP CONSTRAINT "user_role_check";--> statement-breakpoint
CREATE UNIQUE INDEX "user_single_developer" ON "user" USING btree ("role") WHERE role = 'developer';--> statement-breakpoint
ALTER TABLE "user" ADD CONSTRAINT "user_owner_center_check" CHECK (("user"."role" IN ('developer', 'owner')) = ("user"."center_id" IS NULL));--> statement-breakpoint
ALTER TABLE "user" ADD CONSTRAINT "user_role_check" CHECK ("user"."role" IN ('developer', 'owner', 'manager', 'staff', 'student', 'parent'));