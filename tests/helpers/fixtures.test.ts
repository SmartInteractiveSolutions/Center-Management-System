import { afterAll, describe, expect, it } from "vitest";
import { centers } from "@/db/schema";
import { createFixture, makeActor } from "./fixtures";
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

  it("makeActor creates a staff actor with its permissions", async () => {
    const fx = await createFixture();
    dbs.push(fx.db);
    const actor = await makeActor(fx, {
      role: "staff",
      center: "miami",
      username: "staff1",
      permissions: ["groups.view"],
    });
    expect(actor.permissions.has("groups.view")).toBe(true);
    expect(actor.centerId).toBe(fx.miamiId);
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
