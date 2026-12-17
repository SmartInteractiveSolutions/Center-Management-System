import { describe, it, expect } from "vitest";
import { count } from "drizzle-orm";
import { createTestDb } from "../helpers/test-db";
import { centers } from "@/db/schema";

describe("centers", () => {
  it("applies migrations and stores a center", async () => {
    const db = await createTestDb();
    await db
      .insert(centers)
      .values({ code: "miami", name: "ميامي", codePrefix: "M" });
    const rows = await db.select().from(centers);
    expect(rows).toHaveLength(1);
    expect(rows[0].name).toBe("ميامي");
    expect(rows[0].active).toBe(true);
  });

  it("rejects a duplicate center code", async () => {
    const db = await createTestDb();
    await db.insert(centers).values({ code: "miami", name: "ميامي", codePrefix: "M" });
    await expect(
      db.insert(centers).values({ code: "miami", name: "ميامي 2", codePrefix: "N" }),
    ).rejects.toThrow();
  });

  it("rejects a duplicate code prefix", async () => {
    const db = await createTestDb();
    await db.insert(centers).values({ code: "aa", name: "أ", codePrefix: "M" });
    await expect(
      db.insert(centers).values({ code: "bb", name: "ب", codePrefix: "M" }),
    ).rejects.toThrow();
  });

  it("the first billed month is empty, or a real YYYY-MM", async () => {
    const db = await createTestDb();
    const add = (code: string, codePrefix: string, feesFrom?: string) =>
      db.insert(centers).values({ code, name: code, codePrefix, feesFrom }).returning();
    expect((await add("aa", "A"))[0].feesFrom).toBeNull();
    expect((await add("bb", "B", "2027-01"))[0].feesFrom).toBe("2027-01");
    for (const bad of ["2027-13", "2027-1", "2027-01-01", ""]) await expect(add("cc", "C", bad), bad).rejects.toThrow();
  });

  it("stores more than two branches", async () => {
    const db = await createTestDb();
    await db.insert(centers).values([
      { code: "aa", name: "أ", codePrefix: "A" },
      { code: "bb", name: "ب", codePrefix: "B" },
      { code: "cc", name: "ج", codePrefix: "C" },
    ]);
    const [{ n }] = await db.select({ n: count() }).from(centers);
    expect(n).toBe(3);
  });
});
