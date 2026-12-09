import { describe, expect, it } from "vitest";
import { eq, inArray } from "drizzle-orm";
import { permissionSets, user, userPermissions } from "@/db/schema";
import { DEMO_PASSWORD, DEMO_USERNAMES, seed } from "@/db/seed";
import { removeDemoAccounts } from "@/db/remove-demo";
import { createFixture, makeActor } from "../helpers/fixtures";

const DEVELOPER = { email: "dev@example.test", username: "dev", password: "dev-password-1", name: "Developer" };

describe("removeDemoAccounts", () => {
  it("removes all 5 demo users, their permission rows and the demo set, and leaves the developer", async () => {
    const fx = await createFixture();
    await seed(fx.db, fx.auth, { developer: DEVELOPER, demo: true });
    const before = await fx.db.select({ id: user.id }).from(user).where(inArray(user.username, [...DEMO_USERNAMES]));
    expect(before).toHaveLength(5);

    const result = await removeDemoAccounts(fx.db, fx.auth);
    expect([...result.removed].sort()).toEqual([...DEMO_USERNAMES].sort());
    expect(result.kept).toEqual([]);

    expect(await fx.db.select().from(user).where(inArray(user.username, [...DEMO_USERNAMES]))).toHaveLength(0);
    expect(
      await fx.db.select().from(userPermissions).where(inArray(userPermissions.userId, before.map((b) => b.id))),
    ).toHaveLength(0);
    expect(await fx.db.select().from(user).where(eq(user.id, fx.developer.userId))).toHaveLength(1);
    expect(await fx.db.select().from(permissionSets)).toHaveLength(0);
  });

  it("keeps the demo set while someone still holds it", async () => {
    const fx = await createFixture();
    await seed(fx.db, fx.auth, { developer: DEVELOPER, demo: true });
    const [set] = await fx.db.select().from(permissionSets);
    await makeActor(fx, { role: "staff", center: "miami", username: "real.staff", permissionSetId: set.id });
    await removeDemoAccounts(fx.db, fx.auth);
    expect(await fx.db.select().from(permissionSets)).toHaveLength(1);
  });

  it("keeps an account whose password was changed", async () => {
    const fx = await createFixture();
    await seed(fx.db, fx.auth, { developer: DEVELOPER, demo: true });
    const [staff] = await fx.db.select({ id: user.id }).from(user).where(eq(user.username, "staff.miami"));
    const ctx = await fx.auth.$context;
    await ctx.internalAdapter.updatePassword(staff.id, await ctx.password.hash(`${DEMO_PASSWORD}-changed`));

    const result = await removeDemoAccounts(fx.db, fx.auth);
    expect(result.kept).toEqual(["staff.miami"]);
    expect(result.removed).toHaveLength(4);
    expect(await fx.db.select().from(user).where(eq(user.username, "staff.miami"))).toHaveLength(1);
    expect(await fx.db.select().from(user).where(eq(user.id, fx.developer.userId))).toHaveLength(1);
    expect(await fx.db.select().from(permissionSets)).toHaveLength(1);
  });

  it("skips users that don't exist", async () => {
    const fx = await createFixture();
    expect(await removeDemoAccounts(fx.db, fx.auth)).toEqual({ removed: [], kept: [] });
  });
});
