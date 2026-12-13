import { isAPIError } from "better-auth/api";

/**
 * Outcome mapping for the login server action. Kept out of `actions.ts` (a
 * "use server" module may only export async functions) so it can be unit tested.
 * The action returns an error *code*; the form shows `client.login.errors[code]` from
 * the page's own dictionary, so the message follows the page's language.
 */

export const SIGN_IN_ERROR_CODES = ["invalid", "suspended", "unavailable", "throttled"] as const;
export type SignInErrorCode = (typeof SIGN_IN_ERROR_CODES)[number];

/** Thrown (internally) when the login throttle refuses an attempt before Better Auth runs. */
export class LoginThrottledError extends Error {
  constructor() {
    super("Too many login attempts");
    this.name = "LoginThrottledError";
  }
}

export type LoginMethod = "email" | "username";

/**
 * Which Better Auth sign-in the (already normalized) login identifier goes to: an
 * identifier with `@` is an email (the developer's, or a staff account made with one),
 * anything else a username.
 * Usernames can never contain `@` (see isValidUsername), so the two never overlap.
 */
export function loginMethodFor(identifier: string): LoginMethod {
  return identifier.includes("@") ? "email" : "username";
}

export type SignInFailure = "banned" | "invalid" | "throttled" | "unavailable";

/**
 * - throttled: our own limiter refused the attempt
 * - banned: Better Auth's admin plugin refused a session for a banned user
 * - unavailable: a Better Auth 5xx or FAILED_TO_CREATE_SESSION (signInEmail throws
 *   that one as a 401 in 1.7.30), or any non-API error (DB connection, unexpected bug)
 * - invalid: any other Better Auth API error, i.e. 4xx (wrong credentials, bad input)
 *
 * Only "invalid" counts as a failed attempt for the throttle; "unavailable" is never
 * shown as "wrong password".
 */
export function classifySignInError(err: unknown): SignInFailure {
  if (err instanceof LoginThrottledError) return "throttled";
  if (isAPIError(err)) {
    const code = err.body?.code;
    if (code === "BANNED_USER") return "banned";
    if (code === "FAILED_TO_CREATE_SESSION" || err.statusCode >= 500) return "unavailable";
    return "invalid";
  }
  return "unavailable";
}

const CODES: Record<SignInFailure, SignInErrorCode> = {
  banned: "suspended",
  invalid: "invalid",
  throttled: "throttled",
  unavailable: "unavailable",
};

/** The error code the login form shows for a failure outcome; anything unknown is "invalid". */
export function signInErrorCode(failure: SignInFailure): SignInErrorCode {
  return Object.hasOwn(CODES, failure) ? CODES[failure] : "invalid";
}

/** The error code the login form shows for a failed sign-in. */
export function mapSignInError(err: unknown): SignInErrorCode {
  return signInErrorCode(classifySignInError(err));
}
