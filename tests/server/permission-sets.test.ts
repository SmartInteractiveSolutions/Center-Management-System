import { and, eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { activityLog, permissionSets, user } from "@/db/schema";
import { ForbiddenError, NotFoundError, ValidationError } from "@/lib/errors";
import { PERMISSIONS } from "@/lib/permissions";
import { loadActor, type Actor } from "@/server/actor";
import { createAuthUser } from "@/server/auth-users";
import { createBranch } from "@/server/branches/branches";
import { deleteBranch } from "@/server/branches/deletion";
import {
  createPermissionSet,
  deletePermissionSet,
  listPermissionSets,
  updatePermissionSet,
} from "@/server/permission-sets";
import type { CenterScope } from "@/server/scope";
import { createFixture, makeActor, makePermissionSet, type Fixture } from "../helpers/fixtures";
import { testScope } from "../helpers/scope";

let fx: Fixture;
let owner: Actor;
let miamiManager: Actor;
let seoufManager: Actor;
/** Miami staff holding all 42 keys; still never manages sets. */
let allKeysStaff: Actor;
let all: CenterScope;
let miami: CenterScope;
let seouf: CenterScope;
let setM: string;
let setS: string;
let setG: string;

/** The thrown error, or null when the promise resolves. */
async function errorOf(p: Promise<unknown>): Promise<unknown> {
  try {
    await p;
  } catch (e) {
    return e;
  }
  return null;
}

async function setRow(id: string) {
  const [row] = await fx.db.select().from(permissionSets).where(eq(permissionSets.id, id));
  return row;
}

let staffCount = 0;
/** A login of `role` in `centerId` holding `setId`, inserted directly (no service checks). */
async function holder(centerId: string, setId: string): Promise<string> {
  staffCount += 1;
  const { id } = await createAuthUser(fx.auth, {
    username: `holder.${staffCount}`,
    password: "secret123",
    name: `holder ${staffCount}`,
    role: "staff",
    centerId,
  });
  await fx.db.update(user).set({ permissionSetId: setId }).where(eq(user.id, id));
  return id;
}

const input = (
  name: string,
  scope: "all" | "branch",
  permissions: string[] = ["groups.view"],
  nameEn: string | null = null,
) => ({ name, nameEn, scope, permissions });

beforeAll(async () => {
  fx = await createFixture();
  owner = await makeActor(fx, { role: "owner", username: "owner" });
  miamiManager = await makeActor(fx, { role: "manager", center: "miami", username: "mgr.miami" });
  seoufManager = await makeActor(fx, { role: "manager", center: "seouf", username: "mgr.seouf" });
  allKeysStaff = await makeActor(fx, {
    role: "staff",
    center: "miami",
    username: "staff.allkeys",
    permissions: [...PERMISSIONS],
  });
  setM = await makePermissionSet(fx, { center: "miami", name: "M", permissions: ["rooms.view"] });
  setS = await makePermissionSet(fx, { center: "seouf", name: "S", permissions: ["rooms.view"] });
  setG = await makePermissionSet(fx, { center: null, name: "G", permissions: ["groups.view", "groups.add"] });
  all = await testScope(fx, "all");
  miami = await testScope(fx, fx.miamiId);
  seouf = await testScope(fx, fx.seoufId);
});

describe("isolation", () => {
  it("the owner lists M and G in Miami scope, and M, S and G in all scope; G is editable", async () => {
    expect(allKeysStaff.permissions.size).toBe(42);
    const inMiami = (await listPermissionSets(fx.db, owner, miami)).map((s) => s.id);
    expect(inMiami).toContain(setM);
    expect(inMiami).toContain(setG);
    expect(inMiami).not.toContain(setS);
    const inAll = await listPermissionSets(fx.db, owner, all);
    expect(inAll.map((s) => s.id)).toEqual(expect.arrayContaining([setM, setS, setG]));
    const g = inAll.find((s) => s.id === setG)!;
    expect(g).toMatchObject({
      centerId: null,
      centerName: null,
      name: "G",
      permissions: ["groups.view", "groups.add"],
      editable: true,
    });
  });

  it("orders all-branches sets first, then by branch name, then by name", async () => {
    const rows = await listPermissionSets(fx.db, owner, all);
    const firstBranch = rows.findIndex((r) => r.centerId !== null);
    expect(rows.slice(firstBranch).every((r) => r.centerId !== null)).toBe(true);
    expect(rows.slice(0, firstBranch).every((r) => r.centerId === null)).toBe(true);
    // Each branch's sets sit together (a collation-independent check of "then by branch").
    const branchOrder = rows.slice(firstBranch).map((r) => r.centerId);
    const runs = branchOrder.filter((c, i) => i === 0 || c !== branchOrder[i - 1]);
    expect(new Set(runs).size).toBe(runs.length);
  });

  it("the Miami manager lists M (editable) and G (not editable), never S", async () => {
    const rows = await listPermissionSets(fx.db, miamiManager, miami);
    const ids = rows.map((s) => s.id);
    expect(ids).not.toContain(setS);
    expect(rows.find((s) => s.id === setM)).toMatchObject({ editable: true, centerName: "ميامي" });
    expect(rows.find((s) => s.id === setG)).toMatchObject({ editable: false });
  });

  it("counts holders only in the scope's branches", async () => {
    const setH = await makePermissionSet(fx, { center: null, name: "H", permissions: ["rooms.view"] });
    await holder(fx.miamiId, setH);
    await holder(fx.seoufId, setH);
    await holder(fx.seoufId, setH);
    const holdersIn = async (actor: Actor, scope: CenterScope) =>
      (await listPermissionSets(fx.db, actor, scope)).find((s) => s.id === setH)!.holders;
    expect(await holdersIn(miamiManager, miami)).toBe(1);
    expect(await holdersIn(seoufManager, seouf)).toBe(2);
    expect(await holdersIn(owner, all)).toBe(3);
  });

  it("the Miami manager can't reach S (not found) or edit G (forbidden)", async () => {
    expect(await errorOf(updatePermissionSet(fx.db, miamiManager, miami, setS, input("x", "branch")))).toBeInstanceOf(
      NotFoundError,
    );
    expect(await errorOf(deletePermissionSet(fx.db, miamiManager, miami, setS))).toBeInstanceOf(NotFoundError);
    expect(await errorOf(updatePermissionSet(fx.db, miamiManager, miami, setG, input("x", "all")))).toBeInstanceOf(
      ForbiddenError,
    );
    expect(await errorOf(deletePermissionSet(fx.db, miamiManager, miami, setG))).toBeInstanceOf(ForbiddenError);
    expect((await setRow(setS)).name).toBe("S");
    expect((await setRow(setG)).name).toBe("G");
  });

  it("the Miami manager can't create an all-branches set", async () => {
    expect(
      await errorOf(createPermissionSet(fx.db, miamiManager, miami, input("mgr-global", "all"))),
    ).toBeInstanceOf(ForbiddenError);
    const rows = await fx.db.select().from(permissionSets).where(eq(permissionSets.name, "mgr-global"));
    expect(rows).toHaveLength(0);
  });

  it("staff holding every key get ForbiddenError from all four functions", async () => {
    const s = allKeysStaff;
    expect(await errorOf(listPermissionSets(fx.db, s, miami))).toBeInstanceOf(ForbiddenError);
    expect(await errorOf(createPermissionSet(fx.db, s, miami, input("staff-made", "branch")))).toBeInstanceOf(
      ForbiddenError,
    );
    expect(await errorOf(updatePermissionSet(fx.db, s, miami, setM, input("hacked", "branch")))).toBeInstanceOf(
      ForbiddenError,
    );
    expect(await errorOf(deletePermissionSet(fx.db, s, miami, setM))).toBeInstanceOf(ForbiddenError);
    expect((await setRow(setM)).name).toBe("M");
  });
});

describe("create", () => {
  it("the owner in all scope must choose a branch for a one-branch set", async () => {
    const err = await errorOf(createPermissionSet(fx.db, owner, all, input("needs-branch", "branch")));
    expect(err).toBeInstanceOf(ForbiddenError);
    expect((err as ForbiddenError).payload.code).toBe("chooseBranch");
  });

  it("stores a branch set in the scope's branch and an all-branches set with no branch, and logs both", async () => {
    const { id: branchId } = await createPermissionSet(fx.db, owner, miami, input("branch-made", "branch"));
    expect((await setRow(branchId)).centerId).toBe(fx.miamiId);
    const { id: globalId } = await createPermissionSet(
      fx.db,
      owner,
      miami,
      input("global-made", "all", ["rooms.add", "groups.view"], "Global made"),
    );
    const g = await setRow(globalId);
    expect(g.centerId).toBeNull();
    expect(g.nameEn).toBe("Global made");
    const [log] = await fx.db
      .select()
      .from(activityLog)
      .where(and(eq(activityLog.action, "permission_set.create"), eq(activityLog.entityId, globalId)));
    expect(log.centerId).toBeNull();
    expect(log.entity).toBe("permission_set");
    expect(log.details).toEqual({ name: "global-made", scope: "all", count: 3 });
    const [branchLog] = await fx.db
      .select()
      .from(activityLog)
      .where(and(eq(activityLog.action, "permission_set.create"), eq(activityLog.entityId, branchId)));
    expect(branchLog.centerId).toBe(fx.miamiId);
    expect(branchLog.details).toEqual({ name: "branch-made", scope: "branch", count: 1 });
  });

  it("a manager's branch set goes to their own branch", async () => {
    const { id } = await createPermissionSet(fx.db, seoufManager, seouf, input("seouf-made", "branch"));
    expect((await setRow(id)).centerId).toBe(fx.seoufId);
  });

  it("adds view for a write", async () => {
    const { id } = await createPermissionSet(fx.db, owner, miami, input("rooms-delete", "branch", ["rooms.delete"]));
    expect((await setRow(id)).permissions).toEqual(["rooms.view", "rooms.delete"]);
  });

  it("rejects an unknown key", async () => {
    const err = await errorOf(createPermissionSet(fx.db, owner, miami, input("nuke", "branch", ["nuke.all"])));
    expect(err).toBeInstanceOf(ValidationError);
    expect((err as ValidationError).fieldErrors?.permissions).toBeDefined();
  });

  it("a name is unique within its branch, not across branches", async () => {
    await createPermissionSet(fx.db, owner, miami, input("Reception", "branch"));
    const err = await errorOf(createPermissionSet(fx.db, owner, miami, input("Reception", "branch")));
    expect(err).toBeInstanceOf(ValidationError);
    expect((err as ValidationError).fieldErrors).toEqual({ name: { code: "setNameTaken" } });
    await expect(createPermissionSet(fx.db, owner, seouf, input("Reception", "branch"))).resolves.toHaveProperty("id");
  });

  it("a name is unique among all-branches sets", async () => {
    const err = await errorOf(createPermissionSet(fx.db, owner, all, input("G", "all")));
    expect((err as ValidationError).fieldErrors).toEqual({ name: { code: "setNameTaken" } });
  });

  it("rejects a name of 81 characters", async () => {
    const err = await errorOf(createPermissionSet(fx.db, owner, miami, input("a".repeat(81), "branch")));
    expect(err).toBeInstanceOf(ValidationError);
    expect((err as ValidationError).fieldErrors?.name?.code).toBe("tooLong");
  });
});

describe("stale access", () => {
  it("a holder loses rooms.view on their next loadActor after the set drops it", async () => {
    const setR = await makePermissionSet(fx, {
      center: "miami",
      name: "R",
      permissions: ["rooms.view", "groups.view"],
    });
    const holderActor = await makeActor(fx, {
      role: "staff",
      center: "miami",
      username: "staff.r",
      permissionSetId: setR,
    });
    expect(holderActor.permissions.has("rooms.view")).toBe(true);
    await updatePermissionSet(fx.db, miamiManager, miami, setR, input("R", "branch", ["groups.view"]));
    const reloaded = await loadActor(fx.db, holderActor.userId);
    expect(reloaded!.permissions.has("rooms.view")).toBe(false);
    expect(reloaded!.permissions.has("groups.view")).toBe(true);
    const [log] = await fx.db
      .select()
      .from(activityLog)
      .where(and(eq(activityLog.action, "permission_set.update"), eq(activityLog.entityId, setR)));
    expect(log.details).toEqual({ name: "R", scope: "branch", count: 1 });
    expect(log.centerId).toBe(fx.miamiId);
  });
});

describe("scope change", () => {
  it("all → Miami is blocked while a Seouf staff member holds it, with the count", async () => {
    const setG2 = await makePermissionSet(fx, { center: null, name: "G2", permissions: ["groups.view"] });
    await holder(fx.seoufId, setG2);
    await holder(fx.miamiId, setG2);
    const err = await errorOf(updatePermissionSet(fx.db, owner, miami, setG2, input("G2", "branch")));
    expect(err).toBeInstanceOf(ValidationError);
    expect((err as ValidationError).payload).toEqual({ code: "setHeldElsewhere", params: { count: 1 } });
    const row = await setRow(setG2);
    expect(row.centerId).toBeNull();
    expect(row.permissions).toEqual(["groups.view"]);
  });

  it("all → Miami succeeds when only Miami staff hold it", async () => {
    const setG3 = await makePermissionSet(fx, { center: null, name: "G3", permissions: ["groups.view"] });
    await holder(fx.miamiId, setG3);
    await updatePermissionSet(fx.db, owner, miami, setG3, input("G3", "branch"));
    expect((await setRow(setG3)).centerId).toBe(fx.miamiId);
  });

  it("all → Miami succeeds when it's held only in a deleted branch, and clears that link (R7)", async () => {
    const setG6 = await makePermissionSet(fx, { center: null, name: "G6", permissions: ["groups.view"] });
    const { id: branchId } = await createBranch(fx.db, owner, { name: "فرع قديم", code: "old-branch", codePrefix: "OB" });
    const member = await holder(branchId, setG6);
    await deleteBranch(fx.db, owner, branchId, { confirmName: "فرع قديم" });
    await updatePermissionSet(fx.db, owner, miami, setG6, input("G6", "branch"));
    expect((await setRow(setG6)).centerId).toBe(fx.miamiId);
    const [row] = await fx.db.select().from(user).where(eq(user.id, member));
    expect(row.permissionSetId).toBeNull();
  });

  it("a live Seouf holder still blocks the narrowing with count 1, deleted-branch holders aside", async () => {
    const setG7 = await makePermissionSet(fx, { center: null, name: "G7", permissions: ["groups.view"] });
    const { id: branchId } = await createBranch(fx.db, owner, { name: "فرع مقفول", code: "closed-branch", codePrefix: "CB" });
    const member = await holder(branchId, setG7);
    await deleteBranch(fx.db, owner, branchId, { confirmName: "فرع مقفول" });
    await holder(fx.seoufId, setG7);
    const err = await errorOf(updatePermissionSet(fx.db, owner, miami, setG7, input("G7", "branch")));
    expect((err as ValidationError).payload).toEqual({ code: "setHeldElsewhere", params: { count: 1 } });
    expect((await setRow(setG7)).centerId).toBeNull();
    // Blocked, so nothing was written: the deleted branch's holder keeps the link.
    const [row] = await fx.db.select().from(user).where(eq(user.id, member));
    expect(row.permissionSetId).toBe(setG7);
  });

  it("all → one branch needs a branch picked", async () => {
    const setG5 = await makePermissionSet(fx, { center: null, name: "G5", permissions: ["groups.view"] });
    const err = await errorOf(updatePermissionSet(fx.db, owner, all, setG5, input("G5", "branch")));
    expect((err as ForbiddenError).payload.code).toBe("chooseBranch");
    expect((await setRow(setG5)).centerId).toBeNull();
  });

  it("Miami → all by the owner succeeds; by the Miami manager it's forbidden", async () => {
    const setM2 = await makePermissionSet(fx, { center: "miami", name: "M2", permissions: ["groups.view"] });
    expect(await errorOf(updatePermissionSet(fx.db, miamiManager, miami, setM2, input("M2", "all")))).toBeInstanceOf(
      ForbiddenError,
    );
    expect((await setRow(setM2)).centerId).toBe(fx.miamiId);
    await updatePermissionSet(fx.db, owner, miami, setM2, input("M2", "all"));
    expect((await setRow(setM2)).centerId).toBeNull();
  });

  it("a branch set never moves to another branch", async () => {
    const setM4 = await makePermissionSet(fx, { center: "miami", name: "M4", permissions: ["groups.view"] });
    // The owner edits a Miami set from all scope: it keeps its branch.
    await updatePermissionSet(fx.db, owner, all, setM4, input("M4 renamed", "branch"));
    const row = await setRow(setM4);
    expect(row.centerId).toBe(fx.miamiId);
    expect(row.name).toBe("M4 renamed");
  });

  it("renaming onto a taken name is setNameTaken", async () => {
    const err = await errorOf(updatePermissionSet(fx.db, miamiManager, miami, setM, input("Reception", "branch")));
    expect((err as ValidationError).fieldErrors).toEqual({ name: { code: "setNameTaken" } });
  });
});

describe("delete", () => {
  it("is blocked while 2 accounts hold it, then succeeds after reassigning them, and is logged", async () => {
    const setM3 = await makePermissionSet(fx, { center: "miami", name: "M3", permissions: ["groups.view"] });
    const a = await holder(fx.miamiId, setM3);
    const b = await holder(fx.miamiId, setM3);
    const err = await errorOf(deletePermissionSet(fx.db, miamiManager, miami, setM3));
    expect(err).toBeInstanceOf(ValidationError);
    expect((err as ValidationError).payload).toEqual({ code: "setInUse", params: { count: 2 } });
    expect(await setRow(setM3)).toBeDefined();

    for (const id of [a, b]) await fx.db.update(user).set({ permissionSetId: setM }).where(eq(user.id, id));
    await deletePermissionSet(fx.db, miamiManager, miami, setM3);
    expect(await setRow(setM3)).toBeUndefined();
    const [log] = await fx.db
      .select()
      .from(activityLog)
      .where(and(eq(activityLog.action, "permission_set.delete"), eq(activityLog.entityId, setM3)));
    expect(log.centerId).toBe(fx.miamiId);
    expect(log.details).toEqual({ name: "M3", scope: "branch", count: 1 });
  });

  it("ignores holders in a deleted branch, whose link is cleared (R7)", async () => {
    const setG4 = await makePermissionSet(fx, { center: null, name: "G4", permissions: ["groups.view"] });
    const { id: branchId } = await createBranch(fx.db, owner, { name: "فرع مؤقت", code: "temp-branch", codePrefix: "TB" });
    const member = await holder(branchId, setG4);
    await deleteBranch(fx.db, owner, branchId, { confirmName: "فرع مؤقت" });
    const listed = (await listPermissionSets(fx.db, owner, all)).find((s) => s.id === setG4)!;
    expect(listed.holders).toBe(0);
    await deletePermissionSet(fx.db, owner, all, setG4);
    expect(await setRow(setG4)).toBeUndefined();
    const [row] = await fx.db.select().from(user).where(eq(user.id, member));
    expect(row.permissionSetId).toBeNull();
  });

  it("an unknown or malformed id is not found", async () => {
    expect(await errorOf(deletePermissionSet(fx.db, owner, all, "nope"))).toBeInstanceOf(NotFoundError);
    expect(
      await errorOf(deletePermissionSet(fx.db, owner, all, "00000000-0000-4000-8000-000000000000")),
    ).toBeInstanceOf(NotFoundError);
  });
});
