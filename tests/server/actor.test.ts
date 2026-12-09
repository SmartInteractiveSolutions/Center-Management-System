import { beforeEach, describe, expect, it } from "vitest";
import { eq, sql } from "drizzle-orm";
import { createTestDb } from "../helpers/test-db";
import { centers, user, userPermissions } from "@/db/schema";
import type { Db } from "@/db/types";
import { PERMISSIONS } from "@/lib/permissions";
import type { Role } from "@/lib/roles";
import { createAuth, type Auth } from "@/server/auth-config";
import { createAuthUser } from "@/server/auth-users";
import { loadActor } from "@/server/actor";
import { setUserLocale } from "@/server/locale";

describe("loadActor", () => {
  let db: Db;
  let auth: Auth;
  let miamiId: string;
  let seoufId: string;
  let ownerId: string;
  let developerId: string;
  let managerMiamiId: string;
  let staffMiamiId: string;
  let studentSeoufId: string;

  async function addUser(username: string, role: Role, centerId: string | null, email?: string) {
    const { id } = await createAuthUser(auth, {
      username,
      email,
      password: "secret123",
      name: `اسم ${username}`,
      role,
      centerId,
    });
    return id;
  }

  beforeEach(async () => {
    db = await createTestDb();
    auth = createAuth(db, { withNextCookies: false });
    const [miami, seouf] = await db
      .insert(centers)
      .values([
        { code: "miami", name: "ميامي", codePrefix: "M" },
        { code: "seouf", name: "سيوف", codePrefix: "S" },
      ])
      .returning({ id: centers.id });
    miamiId = miami.id;
    seoufId = seouf.id;

    developerId = await addUser("dev", "developer", null, "dev@example.com");
    ownerId = await addUser("owner", "owner", null);
    managerMiamiId = await addUser("manager.miami", "manager", miamiId);
    staffMiamiId = await addUser("staff.miami", "staff", miamiId);
    studentSeoufId = await addUser("student.seouf", "student", seoufId);
    await db.insert(userPermissions).values({ userId: staffMiamiId, permission: "attendance.take" });
  });

  it("loads a staff user with their center and granted permissions only", async () => {
    const actor = await loadActor(db, staffMiamiId);
    expect(actor).not.toBeNull();
    expect(actor!.userId).toBe(staffMiamiId);
    expect(actor!.role).toBe("staff");
    expect(actor!.centerId).toBe(miamiId);
    expect(actor!.username).toBe("staff.miami");
    expect(actor!.name).toBe("اسم staff.miami");
    expect([...actor!.permissions]).toEqual(["attendance.take"]);
  });

  it("loads the saved locale, ar by default", async () => {
    expect((await loadActor(db, staffMiamiId))!.locale).toBe("ar");
    await setUserLocale(db, staffMiamiId, "en");
    expect((await loadActor(db, staffMiamiId))!.locale).toBe("en");
  });

  it("ignores unknown permission strings stored for staff", async () => {
    await db.insert(userPermissions).values({ userId: staffMiamiId, permission: "nuke.everything" });
    const actor = await loadActor(db, staffMiamiId);
    expect([...actor!.permissions]).toEqual(["attendance.take"]);
  });

  it("gives a manager all 18 permissions", async () => {
    const actor = await loadActor(db, managerMiamiId);
    expect(actor!.role).toBe("manager");
    expect(actor!.centerId).toBe(miamiId);
    expect(actor!.permissions.size).toBe(18);
    expect(new Set(actor!.permissions)).toEqual(new Set(PERMISSIONS));
  });

  it("gives the owner all permissions and no center", async () => {
    const actor = await loadActor(db, ownerId);
    expect(actor!.role).toBe("owner");
    expect(actor!.centerId).toBeNull();
    expect(actor!.permissions.size).toBe(PERMISSIONS.length);
  });

  it("gives the developer all permissions and no center", async () => {
    const actor = await loadActor(db, developerId);
    expect(actor!.role).toBe("developer");
    expect(actor!.centerId).toBeNull();
    expect(actor!.username).toBe("dev");
    expect(new Set(actor!.permissions)).toEqual(new Set(PERMISSIONS));
  });

  it("returns null for a banned developer", async () => {
    await db.update(user).set({ banned: true }).where(eq(user.id, developerId));
    expect(await loadActor(db, developerId)).toBeNull();
  });

  it("fails closed for a developer row that has a center (CHECK bypassed)", async () => {
    await db.execute(sql`alter table "user" drop constraint "user_owner_center_check"`);
    await db.update(user).set({ centerId: miamiId }).where(eq(user.id, developerId));
    expect(await loadActor(db, developerId)).toBeNull();
  });

  it("gives a student an empty permission set even if rows exist", async () => {
    await db.insert(userPermissions).values({ userId: studentSeoufId, permission: "students.view" });
    const actor = await loadActor(db, studentSeoufId);
    expect(actor!.role).toBe("student");
    expect(actor!.centerId).toBe(seoufId);
    expect(actor!.permissions.size).toBe(0);
  });

  it("returns null for an unknown user id", async () => {
    expect(await loadActor(db, "no-such-user")).toBeNull();
  });

  it("returns null for a banned user (no expiry)", async () => {
    await db.update(user).set({ banned: true }).where(eq(user.id, staffMiamiId));
    expect(await loadActor(db, staffMiamiId)).toBeNull();
  });

  it("returns null for a ban that expires in the future", async () => {
    await db
      .update(user)
      .set({ banned: true, banExpires: new Date(Date.now() + 24 * 60 * 60 * 1000) })
      .where(eq(user.id, staffMiamiId));
    expect(await loadActor(db, staffMiamiId)).toBeNull();
  });

  it("ignores a ban that has already expired", async () => {
    await db
      .update(user)
      .set({ banned: true, banExpires: new Date(Date.now() - 24 * 60 * 60 * 1000) })
      .where(eq(user.id, staffMiamiId));
    const actor = await loadActor(db, staffMiamiId);
    expect(actor?.userId).toBe(staffMiamiId);
  });

  it("returns null for a banned owner", async () => {
    await db.update(user).set({ banned: true }).where(eq(user.id, ownerId));
    expect(await loadActor(db, ownerId)).toBeNull();
  });

  it("locks out a deactivated center's users but not the developer, the owner or other centers", async () => {
    await db.update(centers).set({ active: false }).where(eq(centers.id, miamiId));
    await db.update(centers).set({ active: false }).where(eq(centers.id, seoufId));
    expect((await loadActor(db, developerId))?.role).toBe("developer");
    await db.update(centers).set({ active: true }).where(eq(centers.id, seoufId));
    expect(await loadActor(db, staffMiamiId)).toBeNull();
    expect(await loadActor(db, managerMiamiId)).toBeNull();
    expect((await loadActor(db, ownerId))?.role).toBe("owner");
    expect((await loadActor(db, studentSeoufId))?.centerId).toBe(seoufId);
  });

  it("locks out the users of a deleted branch only", async () => {
    await db
      .update(centers)
      .set({ deletedAt: new Date(), purgeAfter: new Date(Date.now() + 7 * 864e5) })
      .where(eq(centers.id, seoufId));
    expect(await loadActor(db, studentSeoufId)).toBeNull();
    expect((await loadActor(db, managerMiamiId))?.centerId).toBe(miamiId);
    expect((await loadActor(db, ownerId))?.role).toBe("owner");
  });
});
