import { afterAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { centers, permissionSets, user } from "@/db/schema";
import { createFixture, makeActor, makePermissionSet } from "./fixtures";
import { closeTestDb, createTestDb } from "./test-db";

describe("test fixtures", () => {
  const dbs: Awaited<ReturnType<typeof createTestDb>>[] = [];
  afterAll(async () => {
    for (const d of dbs) await closeTestDb(d);
  });

  it("createFixture seeds the two centers", async () => {
    const fx = await createFixture();
    dbs.push(fx.db);
    const rows = await fx.db.select({ name: centers.name }).from(centers);
    expect(rows.map((r) => r.name).sort()).toEqual(["السيوف", "ميامي"].sort());
    expect(fx.developer.role).toBe("developer");
  });

  it("makeActor gives a staff actor exactly its permissions, through a set named set-<username>", async () => {
    const fx = await createFixture();
    dbs.push(fx.db);
    const actor = await makeActor(fx, {
      role: "staff",
      center: "miami",
      username: "staff1",
      permissions: ["groups.view"],
    });
    expect([...actor.permissions]).toEqual(["groups.view"]);
    expect(actor.centerId).toBe(fx.miamiId);
    const [row] = await fx.db
      .select({ name: permissionSets.name, centerId: permissionSets.centerId, permissions: permissionSets.permissions })
      .from(user)
      .innerJoin(permissionSets, eq(permissionSets.id, user.permissionSetId))
      .where(eq(user.id, actor.userId));
    expect(row).toEqual({ name: "set-staff1", centerId: fx.miamiId, permissions: ["groups.view"] });
  });

  it("makePermissionSet stores the exact cells; makeActor can link an existing set", async () => {
    const fx = await createFixture();
    dbs.push(fx.db);
    const setId = await makePermissionSet(fx, { center: null, name: "استقبال", permissions: ["rooms.add"] });
    const [set] = await fx.db.select().from(permissionSets).where(eq(permissionSets.id, setId));
    expect(set.centerId).toBeNull();
    expect(set.permissions).toEqual(["rooms.add"]);
    const actor = await makeActor(fx, { role: "staff", center: "seouf", username: "staff2", permissionSetId: setId });
    expect([...actor.permissions]).toEqual(["rooms.add"]);
  });

  it("two test databases are independent", async () => {
    const a = await createTestDb();
    const b = await createTestDb();
    dbs.push(a, b);
    await a.insert(centers).values({ code: "x1", name: "X", codePrefix: "X" });
    expect(await a.select().from(centers)).toHaveLength(1);
    expect(await b.select().from(centers)).toHaveLength(0);
  });
});
