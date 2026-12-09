import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { migrateTo } from "../helpers/migrate-to";
import { migrationsFolder } from "../helpers/test-db";

type SetRow = { id: string; center_id: string | null; name: string; permissions: string[] };

/**
 * Migration 0006: today's per-user ticks become one set per staff member (spec §8, R8).
 * The run goes on through 0007, which drops `user_permissions`.
 */
describe("migration 0006 permission_sets data move", () => {
  let client: PGlite;
  let miami: string;
  let seouf: string;

  async function addUser(
    id: string,
    name: string,
    role: string,
    centerId: string,
    ticks: string[],
    createdAt = "2026-01-01T00:00:00Z",
  ) {
    await client.query(
      `insert into "user" (id, name, email, username, role, center_id, created_at)
       values ($1, $2, $3, $1, $4, $5, $6)`,
      [id, name, `${id}@users.saqr.local`, role, centerId, createdAt],
    );
    for (const t of ticks) {
      await client.query(`insert into user_permissions (user_id, permission) values ($1, $2)`, [id, t]);
    }
  }

  async function userSet(userId: string): Promise<SetRow | null> {
    const { rows } = await client.query<SetRow>(
      `select s.id, s.center_id, s.name, s.permissions
         from "user" u left join permission_sets s on s.id = u.permission_set_id
        where u.id = $1`,
      [userId],
    );
    return rows[0]?.id ? rows[0] : null;
  }

  const longName = "ن".repeat(80);
  // 61 characters whose 60th is a space: the cut must not keep a trailing space.
  const spacedName = `${"ن".repeat(59)} ن`;

  beforeAll(async () => {
    client = new PGlite();
    await migrateTo(client, 5);
    const { rows } = await client.query<{ id: string; code: string }>(
      `insert into centers (code, name, code_prefix) values ('miami', 'ميامي', 'M'), ('seouf', 'السيوف', 'S')
       returning id, code`,
    );
    miami = rows.find((r) => r.code === "miami")!.id;
    seouf = rows.find((r) => r.code === "seouf")!.id;

    await addUser("ahmed", " أحمد ", "staff", miami, ["settings.manage", "groups.view"]);
    await addUser("sara1", "سارة", "staff", miami, ["students.view"], "2026-01-01T00:00:00Z");
    await addUser("sara2", "سارة", "staff", miami, ["logs.view"], "2026-01-02T00:00:00Z");
    await addUser("sara3", "سارة", "staff", seouf, ["payments.collect"]);
    await addUser("acct", "حسابات", "staff", miami, ["accounts.manage"]);
    await addUser("none", "بلا", "staff", miami, []);
    await addUser("nuke", "مجهول", "staff", miami, ["nuke.everything"]);
    await addUser("mgr", "مدير", "manager", miami, ["students.view", "settings.manage"]);
    await addUser("long", longName, "staff", seouf, ["groups.manage"]);
    await addUser("spaced", spacedName, "staff", miami, ["groups.view"]);
    // New-format keys written by this branch's code before 0006 ran.
    await addUser("newfmt", "جديد", "staff", miami, ["rooms.delete"]);

    await migrate(drizzle(client), { migrationsFolder });
  });

  afterAll(async () => {
    await client.close();
  });

  it("moves settings.manage + groups.view into one Miami set «صلاحيات أحمد»", async () => {
    const set = await userSet("ahmed");
    expect(set).not.toBeNull();
    expect(set!.center_id).toBe(miami);
    expect(set!.name).toBe("صلاحيات أحمد");
    const writes = ["teachers", "rooms", "levels"].flatMap((a) => [`${a}.add`, `${a}.edit`, `${a}.delete`]);
    const expected = [...writes, "teachers.view", "rooms.view", "levels.view", "groups.view"].sort();
    expect(expected).toHaveLength(13);
    expect([...set!.permissions].sort()).toEqual(expected);
    const { rows } = await client.query(`select id from permission_sets where name = 'صلاحيات أحمد'`);
    expect(rows).toHaveLength(1);
  });

  it("numbers duplicate names within a branch, oldest first, and not across branches", async () => {
    expect((await userSet("sara1"))!.name).toBe("صلاحيات سارة");
    expect((await userSet("sara2"))!.name).toBe("صلاحيات سارة (2)");
    const seoufSara = await userSet("sara3");
    expect(seoufSara!.name).toBe("صلاحيات سارة");
    expect(seoufSara!.center_id).toBe(seouf);
    expect(seoufSara!.permissions).toEqual(["payments.add", "payments.view"]);
  });

  it("gives accounts.manage exactly the four staff cells", async () => {
    expect((await userSet("acct"))!.permissions).toEqual(["staff.add", "staff.delete", "staff.edit", "staff.view"]);
  });

  it("gives no set to staff without a mapped tick, nor to a manager with stray ticks", async () => {
    expect(await userSet("none")).toBeNull();
    expect(await userSet("nuke")).toBeNull();
    expect(await userSet("mgr")).toBeNull();
    const { rows } = await client.query<{ n: number }>(`select count(*)::int as n from permission_sets`);
    expect(rows[0].n).toBe(8);
  });

  it("keeps a long name within 80 characters", async () => {
    const set = await userSet("long");
    expect(set!.name.startsWith("صلاحيات ن")).toBe(true);
    expect([...set!.name].length).toBeLessThanOrEqual(80);
    expect([...set!.permissions].sort()).toEqual(["groups.add", "groups.delete", "groups.edit", "groups.view"]);
  });

  it("trims a cut name so it never ends in a space", async () => {
    expect(spacedName).toHaveLength(61);
    expect(spacedName[59]).toBe(" ");
    const set = await userSet("spaced");
    expect(set!.name).toBe(`صلاحيات ${"ن".repeat(59)}`);
    expect(set!.name.endsWith(" ")).toBe(false);
  });

  it("keeps new-format keys a staff member already holds", async () => {
    expect((await userSet("newfmt"))!.permissions).toEqual(["rooms.delete", "rooms.view"]);
  });

  it("drops its temp tables, and 0007 drops user_permissions", async () => {
    const { rows } = await client.query<{ t: string | null; m: string | null; up: string | null }>(
      `select to_regclass('_perm_map')::text as t, to_regclass('_moved')::text as m,
              to_regclass('public.user_permissions')::text as up`,
    );
    expect(rows[0]).toEqual({ t: null, m: null, up: null });
  });
});
