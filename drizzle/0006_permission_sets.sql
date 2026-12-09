CREATE TABLE "permission_sets" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"center_id" uuid,
	"name" text NOT NULL,
	"name_en" text,
	"permissions" text[] DEFAULT '{}' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "permission_sets_name_check" CHECK (char_length(btrim("permission_sets"."name")) BETWEEN 1 AND 80),
	CONSTRAINT "permission_sets_name_en_check" CHECK ("permission_sets"."name_en" IS NULL OR char_length(btrim("permission_sets"."name_en")) BETWEEN 1 AND 80)
);
--> statement-breakpoint
ALTER TABLE "user" ADD COLUMN "permission_set_id" uuid;--> statement-breakpoint
ALTER TABLE "permission_sets" ADD CONSTRAINT "permission_sets_center_id_centers_id_fk" FOREIGN KEY ("center_id") REFERENCES "public"."centers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "permission_sets_center_name_unique" ON "permission_sets" USING btree ("center_id","name") WHERE center_id IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "permission_sets_global_name_unique" ON "permission_sets" USING btree ("name") WHERE center_id IS NULL;--> statement-breakpoint
CREATE INDEX "permission_sets_center_idx" ON "permission_sets" USING btree ("center_id");--> statement-breakpoint
ALTER TABLE "user" ADD CONSTRAINT "user_permission_set_id_permission_sets_id_fk" FOREIGN KEY ("permission_set_id") REFERENCES "public"."permission_sets"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "user_permission_set_idx" ON "user" USING btree ("permission_set_id");--> statement-breakpoint
ALTER TABLE "user" ADD CONSTRAINT "user_permission_set_staff_check" CHECK ("user"."role" = 'staff' OR "user"."permission_set_id" IS NULL);--> statement-breakpoint
-- Hand-appended data move (spec §8, R8): each staff account's per-user ticks become one
-- set of its branch. Old key -> new cell (spec §12.1); unknown keys are dropped.
CREATE TEMP TABLE _perm_map (old_key text NOT NULL, new_key text NOT NULL);--> statement-breakpoint
INSERT INTO _perm_map (old_key, new_key) VALUES
	('students.view', 'students.view'),
	('students.create', 'students.add'),
	('students.edit', 'students.edit'),
	('students.delete', 'students.delete'),
	('groups.view', 'groups.view'),
	('groups.manage', 'groups.add'),
	('groups.manage', 'groups.edit'),
	('groups.manage', 'groups.delete'),
	('attendance.take', 'attendance.add'),
	('attendance.edit', 'attendance.edit'),
	('payments.collect', 'payments.add'),
	('payments.void', 'payments.delete'),
	('charges.manage', 'payments.edit'),
	('exams.manage', 'exams.add'),
	('exams.manage', 'exams.edit'),
	('grades.enter', 'exams.add'),
	('grades.enter', 'exams.edit'),
	('reports.financial', 'financialReports.view'),
	('reports.attendance', 'attendanceReports.view'),
	('settings.manage', 'teachers.add'),
	('settings.manage', 'teachers.edit'),
	('settings.manage', 'teachers.delete'),
	('settings.manage', 'rooms.add'),
	('settings.manage', 'rooms.edit'),
	('settings.manage', 'rooms.delete'),
	('settings.manage', 'levels.add'),
	('settings.manage', 'levels.edit'),
	('settings.manage', 'levels.delete'),
	('accounts.manage', 'staff.view'),
	('accounts.manage', 'staff.add'),
	('accounts.manage', 'staff.edit'),
	('accounts.manage', 'staff.delete'),
	('logs.view', 'activityLog.view'),
	-- Identity rows: this branch's code wrote new-format keys before 0006 ran. Overlaps
	-- with the rows above are harmless (keys are aggregated DISTINCT).
	('students.view', 'students.view'),
	('students.add', 'students.add'),
	('students.edit', 'students.edit'),
	('students.delete', 'students.delete'),
	('parents.view', 'parents.view'),
	('parents.add', 'parents.add'),
	('parents.edit', 'parents.edit'),
	('parents.delete', 'parents.delete'),
	('teachers.view', 'teachers.view'),
	('teachers.add', 'teachers.add'),
	('teachers.edit', 'teachers.edit'),
	('teachers.delete', 'teachers.delete'),
	('groups.view', 'groups.view'),
	('groups.add', 'groups.add'),
	('groups.edit', 'groups.edit'),
	('groups.delete', 'groups.delete'),
	('rooms.view', 'rooms.view'),
	('rooms.add', 'rooms.add'),
	('rooms.edit', 'rooms.edit'),
	('rooms.delete', 'rooms.delete'),
	('levels.view', 'levels.view'),
	('levels.add', 'levels.add'),
	('levels.edit', 'levels.edit'),
	('levels.delete', 'levels.delete'),
	('attendance.view', 'attendance.view'),
	('attendance.add', 'attendance.add'),
	('attendance.edit', 'attendance.edit'),
	('payments.view', 'payments.view'),
	('payments.add', 'payments.add'),
	('payments.edit', 'payments.edit'),
	('payments.delete', 'payments.delete'),
	('exams.view', 'exams.view'),
	('exams.add', 'exams.add'),
	('exams.edit', 'exams.edit'),
	('exams.delete', 'exams.delete'),
	('financialReports.view', 'financialReports.view'),
	('attendanceReports.view', 'attendanceReports.view'),
	('staff.view', 'staff.view'),
	('staff.add', 'staff.add'),
	('staff.edit', 'staff.edit'),
	('staff.delete', 'staff.delete'),
	('activityLog.view', 'activityLog.view');--> statement-breakpoint
-- One row per staff account with at least one mapped tick. Every cell also grants its
-- area's view (write implies view, spec §5). Names are «صلاحيات <name>», numbered
-- « (2)», « (3)»… within a branch, oldest account first.
CREATE TEMP TABLE _moved AS
WITH granted AS (
	SELECT up.user_id, array_agg(DISTINCT k.key ORDER BY k.key) AS keys
	FROM user_permissions up
	JOIN _perm_map pm ON pm.old_key = up.permission
	CROSS JOIN LATERAL (VALUES (pm.new_key), (split_part(pm.new_key, '.', 1) || '.view')) AS k(key)
	GROUP BY up.user_id
),
staff AS (
	SELECT
		u.id AS user_id,
		u.center_id,
		g.keys,
		btrim(left(btrim(u.name), 60)) AS base,
		row_number() OVER (PARTITION BY u.center_id, btrim(left(btrim(u.name), 60)) ORDER BY u.created_at, u.id) AS rn
	FROM "user" u
	JOIN granted g ON g.user_id = u.id
	WHERE u.role = 'staff'
)
SELECT
	user_id,
	gen_random_uuid() AS set_id,
	center_id,
	'صلاحيات ' || base || CASE WHEN rn > 1 THEN ' (' || rn || ')' ELSE '' END AS name,
	keys
FROM staff;--> statement-breakpoint
INSERT INTO "permission_sets" ("id", "center_id", "name", "permissions")
SELECT set_id, center_id, name, keys FROM _moved;--> statement-breakpoint
UPDATE "user" SET "permission_set_id" = m.set_id FROM _moved m WHERE "user"."id" = m.user_id;--> statement-breakpoint
DROP TABLE _moved;--> statement-breakpoint
DROP TABLE _perm_map;
