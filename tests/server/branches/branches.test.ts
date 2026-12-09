import { and, eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { activityLog, centers } from "@/db/schema";
import { ForbiddenError, NotFoundError, ValidationError } from "@/lib/errors";
import { loadActor, type Actor } from "@/server/actor";
import { createBranch, listBranches, setBranchActive, updateBranch } from "@/server/branches/branches";
import { createFixture, makeActor, type Fixture } from "../../helpers/fixtures";

let fx: Fixture;
let owner: Actor;
let miamiManager: Actor;
let seoufManager: Actor;

beforeAll(async () => {
  fx = await createFixture();
  owner = await makeActor(fx, { role: "owner", username: "owner1" });
  miamiManager = await makeActor(fx, { role: "manager", center: "miami", username: "mmanager" });
  seoufManager = await makeActor(fx, { role: "manager", center: "seouf", username: "smanager" });
});

async function fieldError(p: Promise<unknown>) {
  const err = await p.then(() => null, (e: unknown) => e);
  expect(err).toBeInstanceOf(ValidationError);
  return (err as ValidationError).fieldErrors;
}

describe("branches service", () => {
  it("forbids a manager", async () => {
    await expect(createBranch(fx.db, miamiManager, { name: "x", code: "xx", codePrefix: "X" })).rejects.toBeInstanceOf(ForbiddenError);
    await expect(listBranches(fx.db, miamiManager)).rejects.toBeInstanceOf(ForbiddenError);
    await expect(updateBranch(fx.db, miamiManager, fx.miamiId, { name: "x" })).rejects.toBeInstanceOf(ForbiddenError);
    await expect(setBranchActive(fx.db, miamiManager, fx.miamiId, false)).rejects.toBeInstanceOf(ForbiddenError);
  });

  it("creates a branch, normalizing and logging", async () => {
    const { id } = await createBranch(fx.db, owner, { name: " زايد ", nameEn: "Zayed", code: " Zayed ", codePrefix: "z" });
    const [row] = await fx.db.select().from(centers).where(eq(centers.id, id));
    expect([row.name, row.code, row.codePrefix, row.nameEn]).toEqual(["زايد", "zayed", "Z", "Zayed"]);
    expect(row.address).toBeNull();
    const logs = await fx.db.select().from(activityLog).where(eq(activityLog.action, "branch.create"));
    expect(logs).toHaveLength(1);
    expect(logs[0].centerId).toBeNull();
    expect(logs[0].entityId).toBe(id);
    const list = await listBranches(fx.db, owner);
    expect(list.map((b) => b.code)).toContain("zayed");
  });

  it("reports taken prefix and code", async () => {
    expect(await fieldError(createBranch(fx.db, owner, { name: "n", code: "fresh", codePrefix: "M" }))).toEqual({ codePrefix: { code: "prefixTaken" } });
    expect(await fieldError(createBranch(fx.db, owner, { name: "n", code: "miami", codePrefix: "Q" }))).toEqual({ code: { code: "codeTaken" } });
  });

  it("validates formats, lengths and the map link", async () => {
    expect((await fieldError(createBranch(fx.db, owner, { name: "n", code: "okcode", codePrefix: "ABCD" })))?.codePrefix?.code).toBe("prefixFormat");
    expect((await fieldError(createBranch(fx.db, owner, { name: "n", code: "1bad", codePrefix: "Q" })))?.code?.code).toBe("codeFormat");
    expect((await fieldError(createBranch(fx.db, owner, { name: "  ", code: "okcode", codePrefix: "Q" })))?.name?.code).toBe("required");
    const long = await fieldError(createBranch(fx.db, owner, { name: "a".repeat(81), code: "okcode", codePrefix: "Q" }));
    expect(long?.name).toEqual({ code: "tooLong", params: { max: 80 } });
    expect((await fieldError(createBranch(fx.db, owner, { name: "n", code: "okcode", codePrefix: "Q", mapUrl: "https://evil.com/maps" })))?.mapUrl?.code).toBe("mapUrl");
  });

  it("updates only the editable fields", async () => {
    await updateBranch(fx.db, owner, fx.miamiId, { name: "ميامي الجديدة", code: "other", codePrefix: "Z", mapUrl: "https://maps.app.goo.gl/abc" });
    const [row] = await fx.db.select().from(centers).where(eq(centers.id, fx.miamiId));
    expect(row.name).toBe("ميامي الجديدة");
    expect(row.code).toBe("miami");
    expect(row.codePrefix).toBe("M");
    expect(row.mapUrl).toBe("https://maps.app.goo.gl/abc");
    const logs = await fx.db.select().from(activityLog).where(and(eq(activityLog.action, "branch.update"), eq(activityLog.centerId, fx.miamiId)));
    expect(logs).toHaveLength(1);
  });

  it("deactivating a branch locks out its users, and reactivating restores them", async () => {
    await setBranchActive(fx.db, owner, fx.seoufId, false);
    expect(await loadActor(fx.db, seoufManager.userId)).toBeNull();
    await setBranchActive(fx.db, owner, fx.seoufId, true);
    expect(await loadActor(fx.db, seoufManager.userId)).not.toBeNull();
    const actions = (await fx.db.select().from(activityLog).where(eq(activityLog.centerId, fx.seoufId))).map((l) => l.action);
    expect(actions).toEqual(expect.arrayContaining(["branch.deactivate", "branch.activate"]));
  });

  it("treats malformed, unknown and deleted ids as not found", async () => {
    await expect(updateBranch(fx.db, owner, "not-a-uuid", { name: "x" })).rejects.toBeInstanceOf(NotFoundError);
    await expect(setBranchActive(fx.db, owner, "00000000-0000-4000-8000-000000000000", true)).rejects.toBeInstanceOf(NotFoundError);
    const { id } = await createBranch(fx.db, owner, { name: "حذف", code: "gone", codePrefix: "G" });
    await fx.db.update(centers).set({ deletedAt: new Date(), purgeAfter: new Date() }).where(eq(centers.id, id));
    await expect(updateBranch(fx.db, owner, id, { name: "x" })).rejects.toBeInstanceOf(NotFoundError);
    await expect(setBranchActive(fx.db, owner, id, false)).rejects.toBeInstanceOf(NotFoundError);
    expect((await listBranches(fx.db, owner)).map((b) => b.id)).not.toContain(id);
  });
});
