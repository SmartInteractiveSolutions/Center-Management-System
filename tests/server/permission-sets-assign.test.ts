import { eq, isNull, or } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { permissionSets } from "@/db/schema";
import { ForbiddenError, NotFoundError, ValidationError } from "@/lib/errors";
import type { Actor } from "@/server/actor";
import { listAssignableSets, lockGivableSet } from "@/server/permission-sets";
import { createFixture, makeActor, makePermissionSet, type Fixture } from "../helpers/fixtures";

let fx: Fixture;
let giver: Actor;
let manager: Actor;
let viewer: Actor;
let miamiSmall: string;
let globalSmall: string;
let miamiBig: string;
let seoufSmall: string;

async function codeOf(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (e) {
    if (e instanceof ValidationError) {
      const field = e.fieldErrors?.permissionSetId?.code;
      return field ? `${e.payload.code}:${field}` : e.payload.code;
    }
    if (e instanceof ForbiddenError) return e.payload.code;
    if (e instanceof NotFoundError) return "notFound";
    throw e;
  }
  return "ok";
}

beforeAll(async () => {
  fx = await createFixture();
  giver = await makeActor(fx, {
    role: "staff",
    center: "miami",
    username: "giver",
    permissions: ["staff.view", "staff.add", "groups.view"],
  });
  manager = await makeActor(fx, { role: "manager", center: "miami", username: "mgr" });
  viewer = await makeActor(fx, {
    role: "staff",
    center: "miami",
    username: "viewer",
    permissions: ["staff.view", "groups.view"],
  });
  miamiSmall = await makePermissionSet(fx, { center: "miami", name: "miami-small", permissions: ["groups.view"] });
  globalSmall = await makePermissionSet(fx, { center: null, name: "global-small", permissions: ["groups.view"] });
  miamiBig = await makePermissionSet(fx, {
    center: "miami",
    name: "miami-big",
    permissions: ["groups.view", "groups.add"],
  });
  seoufSmall = await makePermissionSet(fx, { center: "seouf", name: "seouf-small", permissions: ["groups.view"] });
});

describe("listAssignableSets", () => {
  it("gives a staff giver only the Miami and all-branches sets within their own cells", async () => {
    const sets = await listAssignableSets(fx.db, giver, fx.miamiId);
    const ids = sets.map((s) => s.id);
    expect(ids).toContain(miamiSmall);
    expect(ids).toContain(globalSmall);
    expect(ids).not.toContain(miamiBig);
    expect(ids).not.toContain(seoufSmall);
    const global = sets.find((s) => s.id === globalSmall)!;
    expect(global).toEqual({
      id: globalSmall,
      name: "global-small",
      nameEn: null,
      centerId: null,
      permissions: ["groups.view"],
    });
    const names = sets.map((s) => s.name);
    expect(names).toEqual([...names].sort());
  });

  it("gives a manager every Miami and all-branches set and no Seouf set", async () => {
    const sets = await listAssignableSets(fx.db, manager, fx.miamiId);
    const expected = await fx.db
      .select({ id: permissionSets.id })
      .from(permissionSets)
      .where(or(eq(permissionSets.centerId, fx.miamiId), isNull(permissionSets.centerId)));
    expect(sets.map((s) => s.id).sort()).toEqual(expected.map((s) => s.id).sort());
    expect(sets.map((s) => s.id)).toContain(miamiBig);
    expect(sets.map((s) => s.id)).not.toContain(seoufSmall);
  });

  it("refuses staff without staff.add or staff.edit", async () => {
    await expect(listAssignableSets(fx.db, viewer, fx.miamiId)).rejects.toBeInstanceOf(ForbiddenError);
  });

  it("refuses a branch actor asking for another branch", async () => {
    await expect(listAssignableSets(fx.db, manager, fx.seoufId)).rejects.toBeInstanceOf(ForbiddenError);
  });

  it("lists another branch's sets for the developer", async () => {
    const sets = await listAssignableSets(fx.db, fx.developer, fx.seoufId);
    expect(sets.map((s) => s.id)).toContain(seoufSmall);
    expect(sets.map((s) => s.id)).not.toContain(miamiSmall);
  });
});

describe("lockGivableSet", () => {
  const lock = (actor: Actor, centerId: string, setId: unknown) =>
    fx.db.transaction((tx) => lockGivableSet(tx, actor, centerId, setId));

  it("returns a givable set of the branch or all branches", async () => {
    expect((await lock(giver, fx.miamiId, miamiSmall)).name).toBe("miami-small");
    expect((await lock(giver, fx.miamiId, globalSmall)).centerId).toBeNull();
  });

  it("refuses another branch's set, a malformed id and a missing id as notInBranch", async () => {
    expect(await codeOf(lock(giver, fx.miamiId, seoufSmall))).toBe("notInBranch:notInBranch");
    expect(await codeOf(lock(giver, fx.miamiId, "nope"))).toBe("notInBranch:notInBranch");
    expect(await codeOf(lock(giver, fx.miamiId, 42))).toBe("notInBranch:notInBranch");
    expect(await codeOf(lock(giver, fx.miamiId, "00000000-0000-4000-8000-000000000000"))).toBe(
      "notInBranch:notInBranch",
    );
  });

  it("refuses a set granting more than the giver holds", async () => {
    expect(await codeOf(lock(giver, fx.miamiId, miamiBig))).toBe("cannotGrant");
    expect(await codeOf(lock(manager, fx.miamiId, miamiBig))).toBe("ok");
  });
});
