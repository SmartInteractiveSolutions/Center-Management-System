import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { nextCookies } from "better-auth/next-js";
import { admin, username } from "better-auth/plugins";
import { adminAc, userAc } from "better-auth/plugins/admin/access";
import * as schema from "@/db/schema";
import type { Db } from "@/db/types";

/**
 * Builds the Better Auth instance for a given database.
 *
 * This module must not import `@/db/client` (server-only, Neon) so that tests,
 * scripts and the Better Auth CLI can build an instance against any `Db`.
 * The app's singleton lives in `@/server/auth`.
 */
export function createAuth(db: Db, options: { withNextCookies?: boolean } = {}) {
  const { withNextCookies = true } = options;

  return betterAuth({
    // transaction: wraps multi-step writes (e.g. admin createUser's user + credential
    // account) in one DB transaction. Works on PGlite (tests) and the Neon Pool driver.
    database: drizzleAdapter(db, { provider: "pg", schema, transaction: true }),
    session: {
      // 30-day sessions, refreshed (sliding) at most once a day.
      expiresIn: 60 * 60 * 24 * 30,
      updateAge: 60 * 60 * 24,
    },
    emailAndPassword: {
      enabled: true,
      // Accounts are created by an admin only (see createAuthUser).
      disableSignUp: true,
      minPasswordLength: 6,
    },
    user: {
      additionalFields: {
        centerId: { type: "string", required: false, input: false },
        phone: { type: "string", required: false, input: false },
      },
    },
    plugins: [
      // Usernames are the login identity; only server code may change them.
      username({ immutableUsername: true }),
      admin({
        defaultRole: "student",
        adminRoles: ["developer", "owner"],
        // better-auth >= 1.7 requires every role named in adminRoles/createUser to be
        // declared here. Only the developer and the owner get Better Auth's admin
        // statements; the app's own permission layer (not Better Auth's admin
        // endpoints, which are not routed over HTTP) governs everyone else.
        roles: {
          developer: adminAc,
          owner: adminAc,
          manager: userAc,
          staff: userAc,
          student: userAc,
          parent: userAc,
        },
      }),
      // nextCookies must be the last plugin.
      ...(withNextCookies ? [nextCookies()] : []),
    ],
  });
}

export type Auth = ReturnType<typeof createAuth>;
