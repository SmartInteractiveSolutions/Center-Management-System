import { beforeEach, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import { createTestDb } from "../helpers/test-db";
import { centers, user } from "@/db/schema";
import type { Db } from "@/db/types";

/** Database-level guarantees on "user" (migrations 0002, 0003), independent of Better Auth. */
describe("user table constraints", () => {
  let db: Db;
  let miamiId: string;

  beforeEach(async () => {
    db = await createTestDb();
    const [miami] = await db
      .insert(centers)
      .values({ code: "miami", name: "ميامي", codePrefix: "M" })
      .returning({ id: centers.id });
    miamiId = miami.id;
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

  it("accepts one developer, one owner and every valid center-bound role", async () => {
    await db.insert(user).values(row("dev1", "developer", null));
    await db.insert(user).values(row("owner1", "owner", null));
    for (const role of ["manager", "staff", "student", "parent"]) {
      await db.insert(user).values(row(`${role}1`, role, miamiId));
    }
    expect(await db.select().from(user)).toHaveLength(6);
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

  it("rejects a second owner", async () => {
    await db.insert(user).values(row("owner1", "owner", null));
    await expect(db.insert(user).values(row("owner2", "owner", null))).rejects.toThrow();
    expect(await db.select().from(user)).toHaveLength(1);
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
});
