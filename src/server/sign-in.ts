import { eq } from "drizzle-orm";
import {
  LoginThrottledError,
  classifySignInError,
  loginMethodFor,
  type SignInFailure,
} from "@/lib/sign-in-result";
import { user } from "@/db/schema";
import type { Db } from "@/db/types";
import { normalizeUsername } from "@/lib/roles";
import type { Auth } from "./auth-config";
import { SYNTHETIC_EMAIL_DOMAIN } from "./auth-users";
import {
  clearLoginFailures,
  isLoginThrottled,
  recordLoginFailure,
} from "./login-throttle";
import { logServerError } from "./log";

/**
 * The credential check behind the login server action: throttle, route to Better
 * Auth's username or email sign-in, record or clear failures. Pure (takes `db` and
 * `auth`, no Next.js or server-only imports) so it is tested on PGlite; the action
 * adds the form parsing, the loadActor lockout and the redirect.
 */

/** Thrown (internally) for an identifier that may never sign in: a synthetic email. */
export class RefusedIdentifierError extends Error {
  constructor() {
    super("Refused login identifier");
    this.name = "RefusedIdentifierError";
  }
}

/** True for a (normalized) synthetic `…@users.saqr.local` email. */
export function isSyntheticEmail(normalized: string): boolean {
  return normalized.endsWith(`@${SYNTHETIC_EMAIL_DOMAIN}`);
}

/**
 * The throttle bucket for a (normalized) identifier: one per account. A username is
 * its own subject; an email resolves to its account's username (one indexed lookup on
 * the unique email), or stays the email when no account has it. Signing in by email
 * or by username therefore counts against the same `user:<username>` bucket.
 */
export async function throttleSubjectFor(db: Db, normalized: string): Promise<string> {
  if (loginMethodFor(normalized) === "username") return normalized;
  const [row] = await db
    .select({ username: user.username })
    .from(user)
    .where(eq(user.email, normalized))
    .limit(1);
  return row?.username ?? normalized;
}

export type SignInAttempt = {
  /** As typed (trimmed and lowercased here). */
  identifier: string;
  password: string;
  ip: string;
  /** Request headers for Better Auth (cookies are set on the response through them). */
  headers: Headers;
};

export type SignInOutcome =
  | { ok: true; userId: string; token: string }
  | { ok: false; failure: SignInFailure };

type SignedIn = { token: string; user: { id: string } } | null;

/**
 * Checks the credentials. Only an "invalid" outcome is recorded as a failed attempt;
 * a success clears the account's failures (best effort). A synthetic email is refused
 * before Better Auth runs and counts as a failure on its account's bucket.
 */
export async function attemptSignIn(
  db: Db,
  auth: Auth,
  input: SignInAttempt,
): Promise<SignInOutcome> {
  const identifier = normalizeUsername(input.identifier);
  const { password, headers } = input;
  const keys = { username: identifier, ip: input.ip };

  let signedIn: SignedIn;
  try {
    keys.username = await throttleSubjectFor(db, identifier);
    if (await isLoginThrottled(db, keys)) throw new LoginThrottledError();
    if (loginMethodFor(identifier) === "email") {
      if (isSyntheticEmail(identifier)) throw new RefusedIdentifierError();
      signedIn = await auth.api.signInEmail({ body: { email: identifier, password }, headers });
    } else {
      signedIn = await auth.api.signInUsername({
        body: { username: identifier, password },
        headers,
      });
    }
  } catch (error) {
    const failure =
      error instanceof RefusedIdentifierError ? "invalid" : classifySignInError(error);
    if (failure === "invalid") {
      await recordLoginFailure(db, keys).catch((e: unknown) =>
        logServerError("signIn: recording a failed attempt", e),
      );
    } else if (failure === "unavailable") {
      logServerError("signIn", error);
    }
    return { ok: false, failure };
  }
  if (!signedIn) return { ok: false, failure: "invalid" };

  // The password was right: forget this account's failures (best effort).
  await clearLoginFailures(db, keys.username).catch((e: unknown) =>
    logServerError("signIn: clearing failed attempts", e),
  );
  return { ok: true, userId: signedIn.user.id, token: signedIn.token };
}
