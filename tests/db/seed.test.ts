import { beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb } from "../helpers/test-db";
import { centers, permissionSets, user } from "@/db/schema";
import type { Db } from "@/db/types";
import { seed } from "@/db/seed";
import { createAuth, type Auth } from "@/server/auth-config";

const developer = {
  email: "Dev@Example.com",
  username: "Dev",
  password: "dev-pass-1",
  name: "المطوّر",
};

describe("seed", () => {
  let db: Db;
  let auth: Auth;

  beforeEach(async () => {
    db = await createTestDb();
    auth = createAuth(db, { withNextCookies: false });
  });

  it("is idempotent: two runs leave 2 centers, 1 developer with its real email and no owner", async () => {
    const first = await seed(db, auth, { developer });
    const second = await seed(db, auth, { developer });
    expect(second).toEqual(first);
    expect(await db.select().from(centers)).toHaveLength(2);
    const users = await db.select().from(user);
    expect(users).toHaveLength(1);
    expect(users[0].id).toBe(first.developerId);
    expect(users[0].role).toBe("developer");
    expect(users[0].username).toBe("dev");
    expect(users[0].email).toBe("dev@example.com");
    expect(users[0].centerId).toBeNull();
    expect(await db.select().from(user).where(eq(user.role, "owner"))).toHaveLength(0);
  });

  it("lets the seeded developer sign in by email", async () => {
    const { developerId } = await seed(db, auth, { developer });
    const result = await auth.api.signInEmail({
      body: { email: "dev@example.com", password: developer.password },
    });
    expect(result.user.id).toBe(developerId);
  });

  it("creates the two centers with the expected codes, names and prefixes", async () => {
    const { miamiId, seoufId } = await seed(db, auth, { developer });
    const [miami] = await db.select().from(centers).where(eq(centers.id, miamiId));
    const [seouf] = await db.select().from(centers).where(eq(centers.id, seoufId));
    expect([miami.code, miami.name, miami.codePrefix]).toEqual(["miami", "ميامي", "M"]);
    expect([seouf.code, seouf.name, seouf.codePrefix]).toEqual(["seouf", "السيوف", "S"]);
  });

  it("with demo creates 6 users (no owner) and staff.miami holds the 4-cell Miami demo set", async () => {
    const { miamiId } = await seed(db, auth, { developer, demo: true });
    expect(await db.select().from(user)).toHaveLength(6);
    expect(await db.select().from(user).where(eq(user.role, "owner"))).toHaveLength(0);
    expect(await db.select().from(user).where(eq(user.role, "developer"))).toHaveLength(1);
    const [staff] = await db.select().from(user).where(eq(user.username, "staff.miami"));
    const [set] = await db.select().from(permissionSets).where(eq(permissionSets.id, staff.permissionSetId!));
    expect(set.name).toBe("صلاحيات موظف ميامي");
    expect(set.centerId).toBe(miamiId);
    expect([...set.permissions].sort()).toEqual(["attendance.add", "attendance.view", "payments.add", "payments.view"]);
    const others = await db.select().from(user).where(eq(user.username, "manager.miami"));
    expect(others[0].permissionSetId).toBeNull();
  });

  it("demo twice keeps 6 users, one demo set and stable ids", async () => {
    const first = await seed(db, auth, { developer, demo: true });
    const second = await seed(db, auth, { developer, demo: true });
    expect(second).toEqual(first);
    expect(await db.select().from(user)).toHaveLength(6);
    expect(await db.select().from(centers)).toHaveLength(2);
    const sets = await db.select().from(permissionSets);
    expect(sets).toHaveLength(1);
    const [staff] = await db.select().from(user).where(eq(user.username, "staff.miami"));
    expect(staff.permissionSetId).toBe(sets[0].id);
  });

  it("refuses to create a second developer under a different username and email", async () => {
    const first = await seed(db, auth, { developer });
    await expect(
      seed(db, auth, {
        developer: {
          email: "other@example.com",
          username: "other.dev",
          password: "x-pass-12",
          name: "آخر",
        },
      }),
    ).rejects.toThrow(/developer already exists \("dev"\)/i);
    // Never echoes the existing developer's real email.
    await expect(
      seed(db, auth, {
        developer: { email: "x@example.com", username: "x.dev", password: "x-pass-12", name: "x" },
      }),
    ).rejects.toThrow(/^(?![\s\S]*dev@example\.com)/i);
    const users = await db.select().from(user);
    expect(users).toHaveLength(1);
    expect(users[0].id).toBe(first.developerId);
  });

  it("re-runs with the same developer matched by username or by email, in any case", async () => {
    const onWarning = vi.fn();
    const first = await seed(db, auth, { developer, onWarning });
    const sameEmail = await seed(db, auth, {
      developer: { ...developer, username: "renamed.dev", email: " DEV@example.COM " },
      onWarning,
    });
    expect(onWarning).not.toHaveBeenCalled();
    const sameUsername = await seed(db, auth, {
      developer: { ...developer, username: " DEV ", email: "new@example.com" },
      onWarning,
    });
    expect(sameUsername.developerId).toBe(first.developerId);
    expect(sameEmail.developerId).toBe(first.developerId);
    expect(await db.select().from(user)).toHaveLength(1);
  });

  it("warns, without printing either email, when the stored email differs from DEV_EMAIL", async () => {
    await seed(db, auth, { developer });
    const onWarning = vi.fn();
    await seed(db, auth, { developer: { ...developer, email: "new@example.com" }, onWarning });
    expect(onWarning).toHaveBeenCalledTimes(1);
    const message = String(onWarning.mock.calls[0][0]);
    expect(message).toMatch(/DEV_EMAIL/);
    expect(message).toMatch(/kept/i);
    expect(message).not.toMatch(/example\.com/);
    const [row] = await db.select().from(user);
    expect(row.email).toBe("dev@example.com");
  });

  it("refuses a developer username that belongs to a non-developer account", async () => {
    await seed(db, auth, { developer, demo: true });
    await db.delete(user).where(eq(user.role, "developer"));
    await expect(
      seed(db, auth, { developer: { ...developer, username: "manager.miami" } }),
    ).rejects.toThrow(/already exists with role "manager"/);
    expect(await db.select().from(user).where(eq(user.role, "developer"))).toHaveLength(0);
  });

  it("refuses a developer email that belongs to a non-developer account", async () => {
    await seed(db, auth, { developer, demo: true });
    await db.delete(user).where(eq(user.role, "developer"));
    await expect(
      seed(db, auth, {
        developer: { ...developer, email: "manager.miami@users.saqr.local" },
      }),
    ).rejects.toThrow(/already exists with role "manager"/);
    expect(await db.select().from(user).where(eq(user.role, "developer"))).toHaveLength(0);
  });

  it("does not overwrite a center name edited after the first run", async () => {
    const { miamiId } = await seed(db, auth, { developer });
    await db.update(centers).set({ name: "اسم جديد" }).where(eq(centers.id, miamiId));
    await seed(db, auth, { developer });
    const [miami] = await db.select().from(centers).where(eq(centers.id, miamiId));
    expect(miami.name).toBe("اسم جديد");
  });
});
