import { APIError } from "better-auth/api";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createTestDb } from "../helpers/test-db";
import { centers, loginAttempts, session } from "@/db/schema";
import type { Db } from "@/db/types";
import { createAuth, type Auth } from "@/server/auth-config";
import { createAuthUser } from "@/server/auth-users";
import { LOGIN_THROTTLE } from "@/server/login-throttle";
import { attemptSignIn, isSyntheticEmail, throttleSubjectFor } from "@/server/sign-in";

const PASSWORD = "secret123";
const DEV_EMAIL = "dev@example.com";

describe("sign-in core (throttle subject and identifier routing)", () => {
  let db: Db;
  let auth: Auth;
  let ipCounter = 0;

  /** A fresh IP per attempt, so only the per-account bucket can throttle. */
  const attempt = (identifier: string, password: string) =>
    attemptSignIn(db, auth, {
      identifier,
      password,
      ip: `198.51.100.${++ipCounter}`,
      headers: new Headers(),
    });

  async function failTimes(identifier: string, n: number) {
    for (let i = 0; i < n; i++) {
      const outcome = await attempt(identifier, "wrong-pass");
      expect(outcome).toMatchObject({ ok: false, failure: "invalid" });
    }
  }

  async function userKeys() {
    const rows = await db.select({ key: loginAttempts.key }).from(loginAttempts);
    return rows.map((r) => r.key).filter((k) => k.startsWith("user:"));
  }

  beforeEach(async () => {
    db = await createTestDb();
    auth = createAuth(db, { withNextCookies: false });
    const [miami] = await db
      .insert(centers)
      .values({ code: "miami", name: "ميامي", codePrefix: "M" })
      .returning({ id: centers.id });
    await createAuthUser(auth, {
      username: "dev",
      email: DEV_EMAIL,
      password: PASSWORD,
      name: "المطوّر",
      role: "developer",
      centerId: null,
    });
    await createAuthUser(auth, {
      username: "staff.one",
      password: PASSWORD,
      name: "موظف",
      role: "staff",
      centerId: miami.id,
    });
  });

  describe("throttleSubjectFor", () => {
    it("keys a username as itself and an email as its account's username", async () => {
      expect(await throttleSubjectFor(db, "dev")).toBe("dev");
      expect(await throttleSubjectFor(db, DEV_EMAIL)).toBe("dev");
      expect(await throttleSubjectFor(db, "staff.one@users.saqr.local")).toBe("staff.one");
    });

    it("falls back to the email when no account has it", async () => {
      expect(await throttleSubjectFor(db, "nobody@example.com")).toBe("nobody@example.com");
    });
  });

  it("recognizes the synthetic domain (normalized input)", () => {
    expect(isSyntheticEmail("staff.one@users.saqr.local")).toBe(true);
    expect(isSyntheticEmail(DEV_EMAIL)).toBe(false);
    expect(isSyntheticEmail("staff.one")).toBe(false);
    expect(isSyntheticEmail("x@users.saqr.local.evil.com")).toBe(false);
  });

  it("signs in on both paths and returns the user id", async () => {
    const byEmail = await attempt(DEV_EMAIL, PASSWORD);
    const byUsername = await attempt("dev", PASSWORD);
    expect(byEmail.ok && byUsername.ok).toBe(true);
    if (byEmail.ok && byUsername.ok) expect(byEmail.userId).toBe(byUsername.userId);
  });

  it("5 failures by username throttle the email path for that account", async () => {
    await failTimes("dev", LOGIN_THROTTLE.maxPerUsername);
    expect(await attempt(DEV_EMAIL, PASSWORD)).toMatchObject({ ok: false, failure: "throttled" });
    expect(await userKeys()).toEqual(Array(LOGIN_THROTTLE.maxPerUsername).fill("user:dev"));
  });

  it("5 failures by email throttle the username path for that account", async () => {
    await failTimes(DEV_EMAIL, LOGIN_THROTTLE.maxPerUsername);
    expect(await attempt("dev", PASSWORD)).toMatchObject({ ok: false, failure: "throttled" });
  });

  it("mixed failures across both paths share one bucket", async () => {
    await failTimes("dev", 3);
    await failTimes(DEV_EMAIL, 2);
    expect(await attempt("dev", PASSWORD)).toMatchObject({ ok: false, failure: "throttled" });
  });

  it("refuses a synthetic-domain identifier before Better Auth, as a recorded failure", async () => {
    const outcome = await attempt("staff.one@users.saqr.local", PASSWORD);
    expect(outcome).toMatchObject({ ok: false, failure: "invalid" });
    expect(await db.select().from(session)).toHaveLength(0);
    // Recorded on the account's own bucket, so it counts with username failures.
    expect(await userKeys()).toEqual(["user:staff.one"]);
    await failTimes("staff.one", LOGIN_THROTTLE.maxPerUsername - 1);
    expect(await attempt("staff.one", PASSWORD)).toMatchObject({ ok: false, failure: "throttled" });
  });

  it("refuses the synthetic domain in any case and with surrounding spaces", async () => {
    const outcome = await attempt("  Staff.One@USERS.Saqr.Local ", PASSWORD);
    expect(outcome).toMatchObject({ ok: false, failure: "invalid" });
    expect(await db.select().from(session)).toHaveLength(0);
  });

  it("success by email clears failures recorded by username", async () => {
    await failTimes("dev", LOGIN_THROTTLE.maxPerUsername - 1);
    expect((await attempt(DEV_EMAIL, PASSWORD)).ok).toBe(true);
    expect(await userKeys()).toEqual([]);
  });

  it("success by username clears failures recorded by email", async () => {
    await failTimes(DEV_EMAIL, LOGIN_THROTTLE.maxPerUsername - 1);
    expect((await attempt("dev", PASSWORD)).ok).toBe(true);
    expect(await userKeys()).toEqual([]);
  });

  it("does not record a server-side failure (5xx) as a failed attempt", async () => {
    const failingAuth = {
      api: {
        signInUsername: async () => {
          throw new APIError("INTERNAL_SERVER_ERROR", {
            code: "FAILED_TO_CREATE_SESSION",
            message: "Failed to create session",
          });
        },
      },
    } as unknown as Auth;
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const outcome = await attemptSignIn(db, failingAuth, {
        identifier: "dev",
        password: PASSWORD,
        ip: "198.51.100.250",
        headers: new Headers(),
      });
      expect(outcome).toEqual({ ok: false, failure: "unavailable" });
      expect(logged).toHaveBeenCalledOnce();
    } finally {
      logged.mockRestore();
    }
    expect(await db.select().from(loginAttempts)).toHaveLength(0);
  });

  it("keys an unknown email by the email itself", async () => {
    await failTimes("nobody@example.com", 1);
    expect(await userKeys()).toEqual(["user:nobody@example.com"]);
  });
});
