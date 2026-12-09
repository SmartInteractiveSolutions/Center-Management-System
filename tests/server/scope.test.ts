import { beforeEach, describe, expect, it } from "vitest";
import { eq, sql } from "drizzle-orm";
import { pgTable, serial, uuid } from "drizzle-orm/pg-core";
import { createFixture, makeActor, type Fixture } from "../helpers/fixtures";
import { testScope } from "../helpers/scope";
import { centers, levels } from "@/db/schema";
import type { Actor } from "@/server/actor";
import { ForbiddenError, NotFoundError } from "@/lib/errors";
import {
  CENTER_SCOPE_COOKIE,
  assertInScope,
  centerFilter,
  isUuid,
  listSwitchableCenters,
  requireWriteCenter,
  resolveCenterScope,
  scopeCenter,
  scopeLabel,
} from "@/server/scope";

/** Test-only table with a center_id column, created by DDL in the test. */
const t = pgTable("t", {
  id: serial("id"),
  centerId: uuid("center_id"),
});

const ids = (scope: Awaited<ReturnType<typeof testScope>>) =>
  scope.kind === "all" ? [...scope.centerIds].sort() : [scope.centerId];

describe("center scope", () => {
  let fx: Fixture;
  let db: Fixture["db"];
  let miamiId: string;
  let seoufId: string;
  let developer: Actor;
  let owner: Actor;
  let managerMiami: Actor;
  let staffMiami: Actor;
  const both = () => [miamiId, seoufId].sort();

  async function softDelete(id: string) {
    await db
      .update(centers)
      .set({
        deletedAt: new Date(),
        purgeAfter: new Date(Date.now() + 7 * 864e5),
      })
      .where(eq(centers.id, id));
  }

  beforeEach(async () => {
    fx = await createFixture();
    ({ db, miamiId, seoufId, developer } = fx);
    owner = await makeActor(fx, { role: "owner", username: "owner" });
    managerMiami = await makeActor(fx, {
      role: "manager",
      center: "miami",
      username: "manager.miami",
    });
    staffMiami = await makeActor(fx, {
      role: "staff",
      center: "miami",
      username: "staff.miami",
      permissions: ["attendance.add"],
    });
  });

  it("names the scope cookie", () => {
    expect(CENTER_SCOPE_COOKIE).toBe("saqr-center-scope");
  });

  describe("isUuid", () => {
    it("accepts uuids only", () => {
      expect(isUuid("5dcf3008-506a-4cc9-adc5-3d8a28efef6f")).toBe(true);
      expect(isUuid("abc")).toBe(false);
      expect(isUuid(42)).toBe(false);
    });
  });

  describe("resolveCenterScope", () => {
    it("lets the owner pick one active center", async () => {
      expect(await resolveCenterScope(db, owner, seoufId)).toMatchObject({
        kind: "one",
        centerId: seoufId,
      });
    });

    it("returns the canonical center id even if the owner sends it uppercased", async () => {
      expect(await resolveCenterScope(db, owner, seoufId.toUpperCase())).toMatchObject({
        kind: "one",
        centerId: seoufId,
      });
    });

    it("gives the owner all for 'all', empty, null or undefined", async () => {
      for (const v of ["all", "", null, undefined]) {
        const s = await resolveCenterScope(db, owner, v);
        expect(s.kind).toBe("all");
        expect(ids(s)).toEqual(both());
      }
    });

    it("gives the owner all for a malformed or unknown id", async () => {
      for (const v of ["not-a-real-id", "x' or 1=1 --", "00000000-0000-4000-8000-000000000000"]) {
        expect((await resolveCenterScope(db, owner, v)).kind).toBe("all");
      }
    });

    it("gives the owner all for an inactive center and locks out its staff", async () => {
      await db.update(centers).set({ active: false }).where(eq(centers.id, miamiId));
      expect((await resolveCenterScope(db, owner, miamiId)).kind).toBe("all");
    });

    it("lets the developer pick one active center, or all", async () => {
      expect(await resolveCenterScope(db, developer, seoufId)).toMatchObject({
        kind: "one",
        centerId: seoufId,
      });
      expect((await resolveCenterScope(db, developer, "all")).kind).toBe("all");
      expect((await resolveCenterScope(db, developer)).kind).toBe("all");
    });

    it("pins a manager and staff to their own center whatever they request", async () => {
      for (const actor of [managerMiami, staffMiami]) {
        for (const v of [seoufId, "all", undefined]) {
          expect(await resolveCenterScope(db, actor, v)).toMatchObject({
            kind: "one",
            centerId: miamiId,
          });
        }
      }
    });

    it("refuses a non-owner actor without a center instead of widening to all", async () => {
      const broken: Actor = { ...staffMiami, centerId: null };
      await expect(resolveCenterScope(db, broken, "all")).rejects.toBeInstanceOf(ForbiddenError);
    });

    it("refuses a center-bound actor whose center is deleted", async () => {
      await softDelete(miamiId);
      await expect(resolveCenterScope(db, managerMiami, null)).rejects.toBeInstanceOf(
        ForbiddenError,
      );
    });

    it("excludes a deleted branch from the all scope and refuses to pick it", async () => {
      await softDelete(seoufId);
      const all = await resolveCenterScope(db, developer, null);
      expect(all).toMatchObject({ kind: "all", centerIds: [miamiId] });
      expect((await resolveCenterScope(db, developer, seoufId)).kind).toBe("all");
    });

    it("keeps inactive (not deleted) branches in the all scope", async () => {
      await db.update(centers).set({ active: false }).where(eq(centers.id, seoufId));
      expect(ids(await resolveCenterScope(db, owner, null))).toEqual(both());
    });
  });

  describe("listSwitchableCenters", () => {
    it("lists active, non-deleted centers by name for the developer and owner, nothing for others", async () => {
      const [third] = await db
        .insert(centers)
        .values({
          code: "shorouk",
          name: "الشروق",
          nameEn: "Shorouk",
          codePrefix: "R",
        })
        .returning({ id: centers.id });

      const names = async (a: Actor) => (await listSwitchableCenters(db, a)).map((c) => c.id);
      const sorted = [miamiId, seoufId, third.id];
      const listed = await listSwitchableCenters(db, owner);
      expect(listed.map((c) => c.name)).toEqual(
        [...listed.map((c) => c.name)].sort((a, b) => a.localeCompare(b)),
      );
      expect((await names(owner)).sort()).toEqual([...sorted].sort());
      expect(listed.find((c) => c.id === third.id)).toEqual({
        id: third.id,
        name: "الشروق",
        nameEn: "Shorouk",
      });

      await db.update(centers).set({ active: false }).where(eq(centers.id, seoufId));
      expect(await names(owner)).not.toContain(seoufId);

      await softDelete(miamiId);
      expect(await names(developer)).toEqual([third.id]);

      expect(await listSwitchableCenters(db, managerMiami)).toEqual([]);
      expect(await listSwitchableCenters(db, staffMiami)).toEqual([]);
    });

    it("omits a deleted branch", async () => {
      await softDelete(seoufId);
      expect((await listSwitchableCenters(db, owner)).map((c) => c.id)).toEqual([miamiId]);
    });
  });

  describe("centerFilter", () => {
    it("isolates rows to one center, and returns every active row for all", async () => {
      await db.execute(sql`create table t (id serial, center_id uuid)`);
      await db
        .insert(t)
        .values([{ centerId: miamiId }, { centerId: seoufId }, { centerId: miamiId }]);

      const miamiRows = await db
        .select()
        .from(t)
        .where(centerFilter(t.centerId, await testScope(fx, miamiId)));
      expect(miamiRows).toHaveLength(2);
      expect(miamiRows.every((r) => r.centerId === miamiId)).toBe(true);

      const seoufRows = await db
        .select()
        .from(t)
        .where(centerFilter(t.centerId, await testScope(fx, seoufId)));
      expect(seoufRows.map((r) => r.centerId)).toEqual([seoufId]);

      const allRows = await db
        .select()
        .from(t)
        .where(centerFilter(t.centerId, await testScope(fx, "all")));
      expect(allRows).toHaveLength(3);
    });

    it("hides a deleted branch's rows in the all scope", async () => {
      await db.insert(levels).values([
        { centerId: miamiId, name: "أول" },
        { centerId: seoufId, name: "ثان" },
      ]);
      await softDelete(seoufId);
      const rows = await db
        .select()
        .from(levels)
        .where(centerFilter(levels.centerId, await testScope(fx, "all")));
      expect(rows.map((r) => r.centerId)).toEqual([miamiId]);
    });

    it("returns no rows when the all scope has no centers", async () => {
      await db.insert(levels).values({ centerId: miamiId, name: "أول" });
      await softDelete(miamiId);
      await softDelete(seoufId);
      const scope = await testScope(fx, "all");
      expect(scope).toMatchObject({ kind: "all", centerIds: [] });
      const rows = await db.select().from(levels).where(centerFilter(levels.centerId, scope));
      expect(rows).toHaveLength(0);
    });
  });

  describe("assertInScope", () => {
    it("throws NotFoundError for a record from another center", async () => {
      expect(() => assertInScope(managerMiamiScope, seoufId)).toThrow(NotFoundError);
    });

    it("passes for a record in the scoped center, and for any record under all", async () => {
      expect(() => assertInScope(managerMiamiScope, miamiId)).not.toThrow();
      expect(() => assertInScope(allScope, seoufId)).not.toThrow();
    });
  });

  describe("requireWriteCenter", () => {
    it("throws ForbiddenError when the scope is all", async () => {
      expect(() => requireWriteCenter(allScope)).toThrow(ForbiddenError);
      expect(() => requireWriteCenter(allScope)).toThrow("chooseBranch");
    });

    it("returns the center id for a single-center scope", async () => {
      expect(requireWriteCenter(seoufScope)).toBe(seoufId);
    });
  });

  describe("scopeLabel", () => {
    it("gives the passed label for all", async () => {
      expect(await scopeLabel(db, allScope, "كل الفروع", "ar")).toBe("كل الفروع");
    });

    it("localizes the branch name", async () => {
      await db.update(centers).set({ nameEn: "Miami" }).where(eq(centers.id, miamiId));
      const s = await testScope(fx, miamiId);
      expect(await scopeLabel(db, s, "All", "en")).toBe("Miami");
      expect(await scopeLabel(db, s, "الكل", "ar")).toBe("ميامي");
    });

    it("falls back to the Arabic name without an English one", async () => {
      expect(await scopeLabel(db, await testScope(fx, miamiId), "All", "en")).toBe("ميامي");
    });

    it("gives the all label when the center is missing", async () => {
      await db.delete(centers).where(eq(centers.id, seoufId));
      expect(await scopeLabel(db, seoufScope, "All", "en")).toBe("All");
    });
  });

  describe("scopeCenter", () => {
    it("is null for all, and the branch's names for one", async () => {
      expect(await scopeCenter(db, allScope)).toBeNull();
      await db.update(centers).set({ nameEn: "Miami" }).where(eq(centers.id, miamiId));
      expect(await scopeCenter(db, await testScope(fx, miamiId))).toEqual({ name: "ميامي", nameEn: "Miami" });
    });

    it("is null when the center is missing", async () => {
      await db.delete(centers).where(eq(centers.id, seoufId));
      expect(await scopeCenter(db, seoufScope)).toBeNull();
    });
  });

  let allScope: Awaited<ReturnType<typeof testScope>>;
  let seoufScope: Awaited<ReturnType<typeof testScope>>;
  let managerMiamiScope: Awaited<ReturnType<typeof testScope>>;
  beforeEach(async () => {
    allScope = await testScope(fx, "all");
    seoufScope = await testScope(fx, seoufId);
    managerMiamiScope = await resolveCenterScope(db, managerMiami, null);
  });
});
