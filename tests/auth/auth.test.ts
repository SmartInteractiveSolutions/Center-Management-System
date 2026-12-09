import { beforeEach, describe, expect, it } from "vitest";
import { eq, sql } from "drizzle-orm";
import { isAPIError } from "better-auth/api";
import { createTestDb } from "../helpers/test-db";
import { centers, session, user } from "@/db/schema";
import type { Db } from "@/db/types";
import { normalizeUsername } from "@/lib/roles";
import { createAuth, type Auth } from "@/server/auth-config";
import { createAuthUser } from "@/server/auth-users";

describe("auth", () => {
  let db: Db;
  let auth: Auth;
  let miamiId: string;

  beforeEach(async () => {
    db = await createTestDb();
    auth = createAuth(db, { withNextCookies: false });
    const [miami] = await db
      .insert(centers)
      .values({ code: "miami", name: "ميامي", codePrefix: "M" })
      .returning({ id: centers.id });
    miamiId = miami.id;
  });

  it("creates a user that can sign in by username", async () => {
    await createAuthUser(auth, {
      username: "Ahmed.Ali",
      password: "secret123",
      name: "أحمد علي",
      role: "manager",
      centerId: miamiId,
      phone: "01000000000",
    });

    const result = await auth.api.signInUsername({
      body: { username: normalizeUsername(" Ahmed.Ali "), password: "secret123" },
    });

    expect(result?.user).toBeDefined();
    const user = result!.user as typeof result.user & {
      role: string;
      centerId: string | null;
      phone: string | null;
      username: string;
      email: string;
    };
    expect(user.role).toBe("manager");
    expect(user.centerId).toBe(miamiId);
    expect(user.phone).toBe("01000000000");
    expect(user.username).toBe("ahmed.ali");
    expect(user.email).toBe("ahmed.ali@users.saqr.local");
  });

  it("creates the owner with no center", async () => {
    await createAuthUser(auth, {
      username: "owner",
      password: "secret123",
      name: "المالك",
      role: "owner",
      centerId: null,
    });
    const result = await auth.api.signInUsername({
      body: { username: "owner", password: "secret123" },
    });
    const user = result!.user as typeof result.user & { role: string; centerId: string | null };
    expect(user.role).toBe("owner");
    expect(user.centerId).toBeNull();
  });

  it("creates the developer with its real email, no center, and signs in by email or username", async () => {
    await createAuthUser(auth, {
      username: "dev",
      email: "Dev.Maintainer@Example.com",
      password: "secret123",
      name: "المطوّر",
      role: "developer",
      centerId: null,
    });
    const [row] = await db.select().from(user);
    expect(row.email).toBe("dev.maintainer@example.com");
    expect(row.role).toBe("developer");
    expect(row.centerId).toBeNull();

    const byEmail = await auth.api.signInEmail({
      body: { email: "dev.maintainer@example.com", password: "secret123" },
    });
    expect(byEmail.user.id).toBe(row.id);
    const byUsername = await auth.api.signInUsername({
      body: { username: "dev", password: "secret123" },
    });
    expect(byUsername?.user.id).toBe(row.id);
  });

  it("keeps the synthetic email when no email is given", async () => {
    await createAuthUser(auth, {
      username: "staff.one",
      password: "secret123",
      name: "موظف",
      role: "staff",
      centerId: miamiId,
    });
    const [row] = await db.select().from(user);
    expect(row.email).toBe("staff.one@users.saqr.local");
  });

  it("rejects a developer with a center", async () => {
    await expect(
      createAuthUser(auth, {
        username: "dev",
        email: "dev@example.com",
        password: "secret123",
        name: "المطوّر",
        role: "developer",
        centerId: miamiId,
      }),
    ).rejects.toThrow();
    expect(await db.select().from(user)).toHaveLength(0);
  });

  it("rejects a wrong password on the email path with an UNAUTHORIZED API error", async () => {
    await createAuthUser(auth, {
      username: "dev",
      email: "dev@example.com",
      password: "secret123",
      name: "المطوّر",
      role: "developer",
      centerId: null,
    });
    const error = await auth.api
      .signInEmail({ body: { email: "dev@example.com", password: "wrong-pass" } })
      .then(
        () => null,
        (e: unknown) => e,
      );
    expect(isAPIError(error)).toBe(true);
    expect((error as { statusCode: number }).statusCode).toBe(401);
  });

  it("refuses a banned developer's email sign-in with the BANNED_USER code", async () => {
    await createAuthUser(auth, {
      username: "dev",
      email: "dev@example.com",
      password: "secret123",
      name: "المطوّر",
      role: "developer",
      centerId: null,
    });
    await db.update(user).set({ banned: true }).where(eq(user.username, "dev"));
    const error = await auth.api
      .signInEmail({ body: { email: "dev@example.com", password: "secret123" } })
      .then(
        () => null,
        (e: unknown) => e,
      );
    expect(isAPIError(error)).toBe(true);
    expect((error as { body?: { code?: string } }).body?.code).toBe("BANNED_USER");
  });

  it("rejects a wrong password", async () => {
    await createAuthUser(auth, {
      username: "Ahmed.Ali",
      password: "secret123",
      name: "أحمد علي",
      role: "manager",
      centerId: miamiId,
    });

    await expect(
      auth.api.signInUsername({
        body: { username: normalizeUsername(" Ahmed.Ali "), password: "nope" },
      }),
    ).rejects.toThrow("Invalid username or password");
  });

  // The login action maps this exact signal to "هذا الحساب موقوف".
  it("refuses a banned user's sign-in with the BANNED_USER code", async () => {
    await createAuthUser(auth, {
      username: "banned.one",
      password: "secret123",
      name: "موقوف",
      role: "staff",
      centerId: miamiId,
    });
    await db.update(user).set({ banned: true }).where(eq(user.username, "banned.one"));

    const error = await auth.api
      .signInUsername({ body: { username: "banned.one", password: "secret123" } })
      .then(
        () => null,
        (e: unknown) => e,
      );
    expect(isAPIError(error)).toBe(true);
    expect((error as { body?: { code?: string } }).body?.code).toBe("BANNED_USER");
  });

  it("refuses public sign-up", async () => {
    await expect(
      auth.api.signUpEmail({
        // A valid address, so the rejection comes from disableSignUp, not email validation.
        body: { email: "someone@example.com", password: "secret123", name: "x" },
      }),
    ).rejects.toThrow("Email and password sign up is not enabled");
    const users = await db.select().from(user);
    expect(users).toHaveLength(0);
  });

  it("rejects a duplicate username", async () => {
    await createAuthUser(auth, {
      username: "ahmed.ali",
      password: "secret123",
      name: "أحمد علي",
      role: "manager",
      centerId: miamiId,
    });
    await expect(
      createAuthUser(auth, {
        username: " Ahmed.ALI ",
        password: "other123",
        name: "شخص آخر",
        role: "staff",
        centerId: miamiId,
      }),
    ).rejects.toThrow();
    expect(await db.select().from(user)).toHaveLength(1);
  });

  it("rejects a too-short username", async () => {
    await expect(
      createAuthUser(auth, {
        username: "ab",
        password: "secret123",
        name: "x",
        role: "staff",
        centerId: miamiId,
      }),
    ).rejects.toThrow("Username is too short");
  });

  it.each(["ahmed ali", "ahmed-ali", "أحمد"])("rejects the invalid username %j", async (bad) => {
    await expect(
      createAuthUser(auth, {
        username: bad,
        password: "secret123",
        name: "x",
        role: "staff",
        centerId: miamiId,
      }),
    ).rejects.toThrow();
    expect(await db.select().from(user)).toHaveLength(0);
  });

  it("rejects a non-owner without a center", async () => {
    await expect(
      createAuthUser(auth, {
        username: "manager1",
        password: "secret123",
        name: "مدير",
        role: "manager",
        centerId: null,
      }),
    ).rejects.toThrow();
    // Also enforced at the database level, not only through Better Auth.
    await expect(
      db.insert(user).values({
        id: "u1",
        name: "مدير",
        email: "manager1@users.saqr.local",
        username: "manager1",
        role: "manager",
        centerId: null,
      }),
    ).rejects.toThrow();
    expect(await db.select().from(user)).toHaveLength(0);
  });

  it("rejects an owner with a center", async () => {
    await expect(
      createAuthUser(auth, {
        username: "owner2",
        password: "secret123",
        name: "مالك",
        role: "owner",
        centerId: miamiId,
      }),
    ).rejects.toThrow();
    await expect(
      db.insert(user).values({
        id: "u2",
        name: "مالك",
        email: "owner2@users.saqr.local",
        username: "owner2",
        role: "owner",
        centerId: miamiId,
      }),
    ).rejects.toThrow();
    expect(await db.select().from(user)).toHaveLength(0);
  });

  it("rejects a user row with a NULL role (no bypass of the owner/center check)", async () => {
    // A NULL role would make the CHECK evaluate to NULL (= pass); NOT NULL closes that.
    await expect(
      db.execute(
        sql`insert into "user" (id, name, email, username, center_id) values ('u3', 'x', 'x@users.saqr.local', 'u3', ${miamiId})`,
      ),
    ).rejects.toThrow();
    expect(await db.select().from(user)).toHaveLength(0);
  });

  it("keeps usernames immutable even for direct updateUser calls (defense in depth)", async () => {
    await createAuthUser(auth, {
      username: "ahmed.ali",
      password: "secret123",
      name: "أحمد علي",
      role: "manager",
      centerId: miamiId,
    });
    const signIn = await auth.handler(
      new Request("http://localhost:3000/api/auth/sign-in/username", {
        method: "POST",
        headers: { "content-type": "application/json", origin: "http://localhost:3000" },
        body: JSON.stringify({ username: "ahmed.ali", password: "secret123" }),
      }),
    );
    const cookie = signIn.headers
      .getSetCookie()
      .map((c) => c.split(";")[0])
      .join("; ");

    await expect(
      auth.api.updateUser({ headers: new Headers({ cookie }), body: { username: "renamed" } }),
    ).rejects.toThrow("Username cannot be updated");
    const [row] = await db.select().from(user);
    expect(row.username).toBe("ahmed.ali");
  });

  it("creates the user and its credential account atomically (no orphan user on failure)", async () => {
    // Force the second insert (the credential account) to fail inside the database.
    await db.execute(sql`
      create function fail_account_insert() returns trigger language plpgsql as $$
      begin raise exception 'forced account failure'; end $$
    `);
    await db.execute(sql`
      create trigger fail_account_insert before insert on "account"
      for each row execute function fail_account_insert()
    `);

    await expect(
      createAuthUser(auth, {
        username: "orphan.check",
        password: "secret123",
        name: "x",
        role: "staff",
        centerId: miamiId,
      }),
    ).rejects.toThrow();
    // Rolled back together: the user row must not survive the failed account insert.
    expect(await db.select().from(user)).toHaveLength(0);
  });

  it("issues 30-day sessions refreshed at most daily", async () => {
    expect(auth.options.session?.expiresIn).toBe(60 * 60 * 24 * 30);
    expect(auth.options.session?.updateAge).toBe(60 * 60 * 24);

    await createAuthUser(auth, {
      username: "owner",
      password: "secret123",
      name: "المالك",
      role: "owner",
      centerId: null,
    });
    const before = Date.now();
    await auth.api.signInUsername({ body: { username: "owner", password: "secret123" } });
    const [row] = await db.select().from(session);
    const days = (row.expiresAt.getTime() - before) / (24 * 60 * 60 * 1000);
    expect(days).toBeGreaterThan(29.9);
    expect(days).toBeLessThan(30.1);
  });

  it("normalizeUsername trims and lowercases", () => {
    expect(normalizeUsername("  Ahmed.ALI ")).toBe("ahmed.ali");
  });
});
