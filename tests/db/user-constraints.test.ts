import { beforeEach, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import { createTestDb } from "../helpers/test-db";
import { centers, permissionSets, user } from "@/db/schema";
import type { Db } from "@/db/types";
import { pgErrorInfo } from "@/server/db-errors";

async function violated(p: PromiseLike<unknown>): Promise<string | undefined> {
  const err = await Promise.resolve(p).then(
    () => null,
    (e: unknown) => e,
  );
  expect(err, "expected a constraint violation").not.toBeNull();
  return pgErrorInfo(err)?.constraint;
}

/** Database-level guarantees on "user" (migrations 0002, 0003, 0006, 0010), independent of Better Auth. */
describe("user table constraints", () => {
  let db: Db;
  let miamiId: string;
  let seoufId: string;

  beforeEach(async () => {
    db = await createTestDb();
    const [miami, seouf] = await db
      .insert(centers)
      .values([
        { code: "miami", name: "ميامي", codePrefix: "M" },
        { code: "seouf", name: "السيوف", codePrefix: "S" },
      ])
      .returning({ id: centers.id });
    miamiId = miami.id;
    seoufId = seouf.id;
  });

  function row(id: string, role: string, centerId: string | null) {
    return {
      id,
      name: `اسم ${id}`,
      email: `${id}@users.saqr.local`,
      username: id,
      role,
      centerId,
    };
  }

  it("accepts one developer, several owners and every valid center-bound role", async () => {
    await db.insert(user).values(row("dev1", "developer", null));
    await db.insert(user).values(row("owner1", "owner", null));
    await db.insert(user).values(row("owner2", "owner", null));
    await db.insert(user).values(row("owner3", "owner", null));
    for (const role of ["manager", "staff", "student", "parent"]) {
      await db.insert(user).values(row(`${role}1`, role, miamiId));
    }
    expect(await db.select().from(user)).toHaveLength(8);
  });

  it("rejects a developer with a center", async () => {
    await expect(db.insert(user).values(row("dev1", "developer", miamiId))).rejects.toThrow();
    expect(await db.select().from(user)).toHaveLength(0);
  });

  it("rejects a second developer", async () => {
    await db.insert(user).values(row("dev1", "developer", null));
    await expect(db.insert(user).values(row("dev2", "developer", null))).rejects.toThrow();
    expect(await db.select().from(user)).toHaveLength(1);
  });

  it("rejects an owner with a center and a center-bound role without one", async () => {
    await expect(db.insert(user).values(row("owner1", "owner", miamiId))).rejects.toThrow();
    await expect(db.insert(user).values(row("manager1", "manager", null))).rejects.toThrow();
    expect(await db.select().from(user)).toHaveLength(0);
  });

  it("accepts a second owner (0010 dropped user_single_owner); each still needs no center", async () => {
    await db.insert(user).values(row("owner1", "owner", null));
    await db.insert(user).values(row("owner2", "owner", null));
    await expect(db.insert(user).values(row("owner3", "owner", seoufId))).rejects.toThrow();
    const owners = await db.select().from(user).where(sql`role = 'owner'`);
    expect(owners.map((o) => o.id).sort()).toEqual(["owner1", "owner2"]);
    const index = await db.execute(sql`select 1 from pg_indexes where indexname = 'user_single_owner'`);
    expect((index as unknown as { rows: unknown[] }).rows).toHaveLength(0);
  });

  it.each(["admin", "Owner", "Developer", "dev", "teacher", ""])("rejects the invalid role %j", async (role) => {
    await expect(db.insert(user).values(row("someone", role, miamiId))).rejects.toThrow();
    expect(await db.select().from(user)).toHaveLength(0);
  });

  it("rejects a NULL username", async () => {
    await expect(
      db.execute(
        sql`insert into "user" (id, name, email, role, center_id) values ('u1', 'x', 'u1@users.saqr.local', 'staff', ${miamiId})`,
      ),
    ).rejects.toThrow();
    expect(await db.select().from(user)).toHaveLength(0);
  });

  it("defaults locale to ar and rejects other values", async () => {
    await db.insert(user).values(row("staff1", "staff", miamiId));
    const [u] = await db.select({ locale: user.locale }).from(user);
    expect(u.locale).toBe("ar");
    await expect(db.update(user).set({ locale: "fr" })).rejects.toThrow();
    await db.update(user).set({ locale: "en" });
    expect((await db.select({ locale: user.locale }).from(user))[0].locale).toBe("en");
  });

  it("allows a permission set only on staff rows", async () => {
    const [set] = await db.insert(permissionSets).values({ centerId: miamiId, name: "استقبال" }).returning();
    await db.insert(user).values({ ...row("staff1", "staff", miamiId), permissionSetId: set.id });
    await db.insert(user).values(row("manager1", "manager", miamiId));
    expect(
      await violated(db.execute(sql`update "user" set permission_set_id = ${set.id} where id = 'manager1'`)),
    ).toBe("user_permission_set_staff_check");
    expect(
      await violated(db.execute(sql`update "user" set role = 'manager' where id = 'staff1'`)),
    ).toBe("user_permission_set_staff_check");
  });

  it("keeps set names unique within their scope", async () => {
    await db.insert(permissionSets).values({ centerId: null, name: "استقبال" });
    expect(await violated(db.insert(permissionSets).values({ centerId: null, name: "استقبال" }))).toBe(
      "permission_sets_global_name_unique",
    );
    await db.insert(permissionSets).values({ centerId: miamiId, name: "استقبال" });
    await db.insert(permissionSets).values({ centerId: seoufId, name: "استقبال" });
    expect(await violated(db.insert(permissionSets).values({ centerId: miamiId, name: "استقبال" }))).toBe(
      "permission_sets_center_name_unique",
    );
    expect(await db.select().from(permissionSets)).toHaveLength(3);
  });

  it("checks set names: 1-80 characters after trimming, English optional", async () => {
    expect(await violated(db.insert(permissionSets).values({ centerId: miamiId, name: "  " }))).toBe(
      "permission_sets_name_check",
    );
    expect(
      await violated(db.insert(permissionSets).values({ centerId: miamiId, name: "ن".repeat(81) })),
    ).toBe("permission_sets_name_check");
    expect(
      await violated(db.insert(permissionSets).values({ centerId: miamiId, name: "x", nameEn: " " })),
    ).toBe("permission_sets_name_en_check");
    const [set] = await db
      .insert(permissionSets)
      .values({ centerId: miamiId, name: "ن".repeat(80), nameEn: null })
      .returning();
    expect(set.permissions).toEqual([]);
  });

  it("clears a holder's set when the set is deleted", async () => {
    const [set] = await db.insert(permissionSets).values({ centerId: miamiId, name: "استقبال" }).returning();
    await db.insert(user).values({ ...row("staff1", "staff", miamiId), permissionSetId: set.id });
    await db.delete(permissionSets);
    const [u] = await db.select({ setId: user.permissionSetId }).from(user);
    expect(u.setId).toBeNull();
  });
});
