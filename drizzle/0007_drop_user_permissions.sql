-- Hand-prepended data move, a repeat of 0006's (spec §8, R8). 0006 ran on production while
-- the old code still wrote per-user ticks to user_permissions, so any staff account created
-- between 0006 and this migration still has its ticks there. Move them into one set per
-- account before the table goes. Same old -> new mapping, write-implies-view and naming as
-- 0006; only staff without a set yet are moved, so anyone 0006 (or a manager) linked keeps
-- exactly the set they have, and stray ticks of non-staff are ignored.
-- Old key -> new cell (spec §12.1), copied from 0006; unknown keys are dropped.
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
-- One row per unlinked staff account with at least one mapped tick, as in 0006. Names are
-- «صلاحيات <name>», but sets may already exist in the branch (from 0006 or made by hand), so
-- numbering must not reuse a taken name:
--   * taken = the highest number already used in this branch for this exact name: 1 if the
--     bare name exists, n if «<name> (n)» exists. Checked with plain string compares (no
--     regex built from the name, which may hold regex metacharacters).
--   * movers sharing a base name are numbered rn = 1, 2… (oldest account first, created_at,
--     id). With nothing taken, rn 1 keeps the bare name and rn n gets « (n)», as in 0006;
--     otherwise mover rn gets « (taken + rn)», always above every number in use.
--   * a last guard: if a candidate still equals an existing set's name in the branch or
--     another mover's candidate (e.g. a person literally named «سارة (2)»), it falls back to
--     « (<first 8 hex of its new set id>)». Base names are cut to 60 characters, so every
--     name stays within the 80-character check.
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
		'صلاحيات ' || btrim(left(btrim(u.name), 60)) AS full_base,
		row_number() OVER (PARTITION BY u.center_id, btrim(left(btrim(u.name), 60)) ORDER BY u.created_at, u.id) AS rn
	FROM "user" u
	JOIN granted g ON g.user_id = u.id
	WHERE u.role = 'staff' AND u.permission_set_id IS NULL
),
taken AS (
	SELECT
		b.center_id,
		b.full_base,
		coalesce(max(CASE
			WHEN ps.name = b.full_base THEN 1
			WHEN left(ps.name, char_length(b.full_base) + 2) = b.full_base || ' ('
				AND substr(ps.name, char_length(b.full_base) + 3) ~ '^[0-9]{1,9}\)$'
				THEN rtrim(substr(ps.name, char_length(b.full_base) + 3), ')')::int
		END), 0) AS n
	FROM (SELECT DISTINCT center_id, full_base FROM staff) b
	LEFT JOIN "permission_sets" ps ON ps.center_id = b.center_id
	GROUP BY b.center_id, b.full_base
),
candidate AS (
	SELECT
		s.user_id,
		gen_random_uuid() AS set_id,
		s.center_id,
		s.keys,
		s.full_base || CASE
			WHEN t.n = 0 AND s.rn = 1 THEN ''
			ELSE ' (' || (t.n + s.rn) || ')'
		END AS name
	FROM staff s
	JOIN taken t ON t.center_id = s.center_id AND t.full_base = s.full_base
)
SELECT
	c.user_id,
	c.set_id,
	c.center_id,
	CASE
		WHEN EXISTS (SELECT 1 FROM "permission_sets" ps WHERE ps.center_id = c.center_id AND ps.name = c.name)
			OR count(*) OVER (PARTITION BY c.center_id, c.name) > 1
		THEN (SELECT s.full_base FROM staff s WHERE s.user_id = c.user_id) || ' (' || left(c.set_id::text, 8) || ')'
		ELSE c.name
	END AS name,
	c.keys
FROM candidate c;--> statement-breakpoint
INSERT INTO "permission_sets" ("id", "center_id", "name", "permissions")
SELECT set_id, center_id, name, keys FROM _moved;--> statement-breakpoint
UPDATE "user" SET "permission_set_id" = m.set_id FROM _moved m WHERE "user"."id" = m.user_id;--> statement-breakpoint
DROP TABLE _moved;--> statement-breakpoint
DROP TABLE _perm_map;--> statement-breakpoint
DROP TABLE "user_permissions" CASCADE;