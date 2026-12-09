import { and, eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { activityLog, centers, levels, subjects } from "@/db/schema";
import { ForbiddenError, NotFoundError, ValidationError } from "@/lib/errors";
import type { Actor } from "@/server/actor";
import type { CenterScope } from "@/server/scope";
import { createFixture, makeActor, type Fixture } from "./fixtures";
import { testScope } from "./scope";

type Row = { id: string; centerId: string; name: string; nameEn: string | null; centerName: string; centerNameEn: string | null };

export type NamedItemsApi = {
  kind: "level" | "subject";
  /** The access-table area whose cells guard these items. */
  area: "levels";
  table: typeof levels | typeof subjects;
  list: (db: Fixture["db"], actor: Actor, scope: CenterScope) => Promise<Row[]>;
  create: (db: Fixture["db"], actor: Actor, scope: CenterScope, input: unknown) => Promise<{ id: string }>;
  update: (db: Fixture["db"], actor: Actor, scope: CenterScope, id: string, input: unknown) => Promise<void>;
  remove: (db: Fixture["db"], actor: Actor, scope: CenterScope, id: string) => Promise<void>;
};

export type NamedItemsContext = {
  fx: Fixture;
  owner: Actor;
  miamiManager: Actor;
  plainStaff: Actor;
  /** Staff of Miami holding only the area's view cell, or view plus one write cell. */
  viewer: Actor;
  adder: Actor;
  editor: Actor;
  deleter: Actor;
  miami: () => Promise<CenterScope>;
  seouf: () => Promise<CenterScope>;
};

/** The cases levels and subjects share. Call inside a test file; returns the context for extra cases. */
export function namedItemsSuite(api: NamedItemsApi): NamedItemsContext {
  const ctx = {} as NamedItemsContext;
  const { kind, table, area } = api;

  beforeAll(async () => {
    ctx.fx = await createFixture();
    ctx.owner = await makeActor(ctx.fx, { role: "owner", username: "owner1" });
    ctx.miamiManager = await makeActor(ctx.fx, { role: "manager", center: "miami", username: "mmanager" });
    ctx.plainStaff = await makeActor(ctx.fx, { role: "staff", center: "miami", username: "mstaff" });
    const staff = (username: string, ...verbs: ("add" | "edit" | "delete")[]) =>
      makeActor(ctx.fx, {
        role: "staff",
        center: "miami",
        username,
        permissions: [`${area}.view`, ...verbs.map((v) => `${area}.${v}` as const)],
      });
    ctx.viewer = await staff("mviewer");
    ctx.adder = await staff("madder", "add");
    ctx.editor = await staff("meditor", "edit");
    ctx.deleter = await staff("mdeleter", "delete");
    ctx.miami = () => testScope(ctx.fx, ctx.fx.miamiId);
    ctx.seouf = () => testScope(ctx.fx, ctx.fx.seoufId);
  });

  async function fieldErrors(p: Promise<unknown>) {
    const err = await p.then(() => null, (e: unknown) => e);
    expect(err).toBeInstanceOf(ValidationError);
    return (err as ValidationError).fieldErrors;
  }

  describe(`${kind}s: shared service cases`, () => {
    it("refuses to create in the all scope", async () => {
      const all = await testScope(ctx.fx, "all");
      const err = await api.create(ctx.fx.db, ctx.owner, all, { name: "x" }).then(() => null, (e: unknown) => e);
      expect(err).toBeInstanceOf(ForbiddenError);
      expect((err as ForbiddenError).payload.code).toBe("chooseBranch");
    });

    it("creates, rejects a duplicate name in the same branch, allows it in another", async () => {
      const { fx } = ctx;
      const miami = await ctx.miami();
      const { id } = await api.create(fx.db, ctx.miamiManager, miami, { name: " الصف الأول ", nameEn: "Grade 1" });
      const [row] = await fx.db.select().from(table).where(eq(table.id, id));
      expect([row.name, row.nameEn, row.centerId]).toEqual(["الصف الأول", "Grade 1", fx.miamiId]);
      expect(await fieldErrors(api.create(fx.db, ctx.miamiManager, miami, { name: "الصف الأول" }))).toEqual({
        name: { code: "duplicateName" },
      });
      await expect(api.create(fx.db, ctx.owner, await ctx.seouf(), { name: "الصف الأول" })).resolves.toHaveProperty("id");
      const logs = await fx.db.select().from(activityLog).where(and(eq(activityLog.action, `${kind}.create`), eq(activityLog.entityId, id)));
      expect(logs).toHaveLength(1);
      expect(logs[0].centerId).toBe(fx.miamiId);
    });

    it("validates name and English name", async () => {
      const { fx } = ctx;
      const miami = await ctx.miami();
      expect((await fieldErrors(api.create(fx.db, ctx.miamiManager, miami, { name: "  " })))?.name?.code).toBe("required");
      expect((await fieldErrors(api.create(fx.db, ctx.miamiManager, miami, { name: "a".repeat(81) })))?.name).toEqual({
        code: "tooLong",
        params: { max: 80 },
      });
      expect((await fieldErrors(api.create(fx.db, ctx.miamiManager, miami, { name: "v", nameEn: "b".repeat(81) })))?.nameEn?.code).toBe("tooLong");
      const { id } = await api.create(fx.db, ctx.miamiManager, miami, { name: "no-english", nameEn: "  " });
      const [row] = await fx.db.select().from(table).where(eq(table.id, id));
      expect(row.nameEn).toBeNull();
    });

    it("hides another branch's item from update and delete as not found", async () => {
      const { fx } = ctx;
      const miami = await ctx.miami();
      const { id } = await api.create(fx.db, ctx.owner, await ctx.seouf(), { name: "seouf-only" });
      await expect(api.update(fx.db, ctx.miamiManager, miami, id, { name: "hijack" })).rejects.toBeInstanceOf(NotFoundError);
      await expect(api.remove(fx.db, ctx.miamiManager, miami, id)).rejects.toBeInstanceOf(NotFoundError);
      await expect(api.update(fx.db, ctx.miamiManager, miami, "not-a-uuid", { name: "x" })).rejects.toBeInstanceOf(NotFoundError);
    });

    it("lets the owner in the all scope rename a Seouf item, keeping its branch", async () => {
      const { fx } = ctx;
      const { id } = await api.create(fx.db, ctx.owner, await ctx.seouf(), { name: "to-rename" });
      await api.update(fx.db, ctx.owner, await testScope(fx, "all"), id, { name: "renamed", nameEn: "Renamed" });
      const [row] = await fx.db.select().from(table).where(eq(table.id, id));
      expect([row.name, row.nameEn, row.centerId]).toEqual(["renamed", "Renamed", fx.seoufId]);
      const logs = await fx.db.select().from(activityLog).where(and(eq(activityLog.action, `${kind}.update`), eq(activityLog.entityId, id)));
      expect(logs[0].centerId).toBe(fx.seoufId);
    });

    it("reports a duplicate name on update", async () => {
      const { fx } = ctx;
      const miami = await ctx.miami();
      await api.create(fx.db, ctx.miamiManager, miami, { name: "dupe-a" });
      const { id } = await api.create(fx.db, ctx.miamiManager, miami, { name: "dupe-b" });
      expect(await fieldErrors(api.update(fx.db, ctx.miamiManager, miami, id, { name: "dupe-a" }))).toEqual({
        name: { code: "duplicateName" },
      });
    });

    it("deletes an unused item and logs it with the item's center", async () => {
      const { fx } = ctx;
      const miami = await ctx.miami();
      const { id } = await api.create(fx.db, ctx.miamiManager, miami, { name: "free-item" });
      await api.remove(fx.db, ctx.miamiManager, miami, id);
      expect(await fx.db.select().from(table).where(eq(table.id, id))).toHaveLength(0);
      const logs = await fx.db.select().from(activityLog).where(and(eq(activityLog.action, `${kind}.delete`), eq(activityLog.entityId, id)));
      expect(logs).toHaveLength(1);
      expect(logs[0].centerId).toBe(fx.miamiId);
    });

    it(`a viewer (${area}.view) lists but cannot create, update or remove`, async () => {
      const { fx } = ctx;
      const miami = await ctx.miami();
      const { id } = await api.create(fx.db, ctx.miamiManager, miami, { name: "viewer-guarded" });
      expect((await api.list(fx.db, ctx.viewer, miami)).some((r) => r.id === id)).toBe(true);
      await expect(api.create(fx.db, ctx.viewer, miami, { name: "x" })).rejects.toBeInstanceOf(ForbiddenError);
      await expect(api.update(fx.db, ctx.viewer, miami, id, { name: "x" })).rejects.toBeInstanceOf(ForbiddenError);
      await expect(api.remove(fx.db, ctx.viewer, miami, id)).rejects.toBeInstanceOf(ForbiddenError);
    });

    it(`an adder (${area}.view, ${area}.add) creates but cannot update or remove`, async () => {
      const { fx } = ctx;
      const miami = await ctx.miami();
      const { id } = await api.create(fx.db, ctx.adder, miami, { name: "adder-made" });
      await expect(api.update(fx.db, ctx.adder, miami, id, { name: "x" })).rejects.toBeInstanceOf(ForbiddenError);
      await expect(api.remove(fx.db, ctx.adder, miami, id)).rejects.toBeInstanceOf(ForbiddenError);
    });

    it("an editor updates only", async () => {
      const { fx } = ctx;
      const miami = await ctx.miami();
      const { id } = await api.create(fx.db, ctx.miamiManager, miami, { name: "editor-target" });
      await api.update(fx.db, ctx.editor, miami, id, { name: "editor-renamed" });
      const [row] = await fx.db.select().from(table).where(eq(table.id, id));
      expect(row.name).toBe("editor-renamed");
      await expect(api.create(fx.db, ctx.editor, miami, { name: "x" })).rejects.toBeInstanceOf(ForbiddenError);
      await expect(api.remove(fx.db, ctx.editor, miami, id)).rejects.toBeInstanceOf(ForbiddenError);
    });

    it("a deleter removes only", async () => {
      const { fx } = ctx;
      const miami = await ctx.miami();
      const { id } = await api.create(fx.db, ctx.miamiManager, miami, { name: "deleter-target" });
      await expect(api.create(fx.db, ctx.deleter, miami, { name: "x" })).rejects.toBeInstanceOf(ForbiddenError);
      await expect(api.update(fx.db, ctx.deleter, miami, id, { name: "x" })).rejects.toBeInstanceOf(ForbiddenError);
      await api.remove(fx.db, ctx.deleter, miami, id);
      expect(await fx.db.select().from(table).where(eq(table.id, id))).toHaveLength(0);
    });

    it("staff with nothing are refused list", async () => {
      const { fx } = ctx;
      const miami = await ctx.miami();
      const { id } = await api.create(fx.db, ctx.miamiManager, miami, { name: "guarded" });
      await expect(api.list(fx.db, ctx.plainStaff, miami)).rejects.toBeInstanceOf(ForbiddenError);
      await expect(api.create(fx.db, ctx.plainStaff, miami, { name: "x" })).rejects.toBeInstanceOf(ForbiddenError);
      await expect(api.update(fx.db, ctx.plainStaff, miami, id, { name: "x" })).rejects.toBeInstanceOf(ForbiddenError);
      await expect(api.remove(fx.db, ctx.plainStaff, miami, id)).rejects.toBeInstanceOf(ForbiddenError);
    });

    it("lists only the scope's rows, with center names", async () => {
      const { fx } = ctx;
      await api.create(fx.db, ctx.owner, await ctx.seouf(), { name: "shared-seouf" });
      await api.create(fx.db, ctx.miamiManager, await ctx.miami(), { name: "shared-miami" });
      const mine = await api.list(fx.db, ctx.miamiManager, await ctx.miami());
      expect(mine.length).toBeGreaterThan(0);
      expect(mine.every((r) => r.centerId === fx.miamiId)).toBe(true);
      expect(mine[0]).toHaveProperty("centerName");
      expect(mine[0]).toHaveProperty("centerNameEn");
      const all = await api.list(fx.db, ctx.owner, await testScope(fx, "all"));
      expect(new Set(all.map((r) => r.centerId))).toEqual(new Set([fx.miamiId, fx.seoufId]));
      const names = all.map((r) => r.centerName);
      expect(names).toEqual([...names].sort((a, b) => a.localeCompare(b)));
    });

    it("drops a soft-deleted branch from the all-scope list", async () => {
      const { fx } = ctx;
      await api.create(fx.db, ctx.owner, await ctx.seouf(), { name: "gone-with-branch" });
      const now = new Date();
      await fx.db.update(centers).set({ deletedAt: now, purgeAfter: new Date(now.getTime() + 7 * 864e5) }).where(eq(centers.id, fx.seoufId));
      const all = await api.list(fx.db, ctx.owner, await testScope(fx, "all"));
      expect(all.some((r) => r.centerId === fx.seoufId)).toBe(false);
      await fx.db.update(centers).set({ deletedAt: null, purgeAfter: null }).where(eq(centers.id, fx.seoufId));
    });
  });

  return ctx;
}
