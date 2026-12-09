"use server";

import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { z } from "zod";
import { db } from "@/db/client";
import { LOCALE_COOKIE } from "@/i18n/config";
import { postSignInPath } from "@/lib/roles";
import { loadActor } from "@/server/actor";
import { auth } from "@/server/auth";
import { LOCALE_COOKIE_OPTIONS } from "@/server/locale-cookie";
import { clientIpFrom } from "@/server/login-throttle";
import { attemptSignIn } from "@/server/sign-in";
import { signInErrorCode, type SignInErrorCode } from "@/lib/sign-in-result";
import { signInTarget } from "./sign-in-target";

/**
 * - `error`: a code; the form shows `client.login.errors[code]` in the page's language.
 * - `identifier`: echoes the last attempt so the form can keep it after an error.
 * - `attempt`: counts failures, so a repeated error still replays the card's shake.
 * - `redirectTo`: set on success when the form posted with JavaScript (`js=1`).
 */
export type SignInState = {
  error?: SignInErrorCode;
  identifier?: string;
  redirectTo?: string;
  attempt?: number;
};

/** 254: the longest valid email address; usernames are far shorter. */
const MAX_IDENTIFIER = 254;

const credentialsSchema = z.object({
  identifier: z.string().trim().min(1).max(MAX_IDENTIFIER),
  password: z.string().min(6),
});

/**
 * Signs in by username, or by email when the identifier contains `@` (the
 * developer's account), and sends the user to their area's home in their saved
 * language (which also becomes this device's language cookie): by `redirect()` for a
 * plain form post, or by returning `{ redirectTo }` when the form says it runs
 * JavaScript (`js=1`), so navigation starts at once while the form animates. Both
 * sign-ins go through server-side `auth.api` calls (see `attemptSignIn`), so the
 * `/api/auth` HTTP allowlist is unchanged.
 *
 * Throttled per account and per client IP (see `@/server/sign-in` and
 * `@/server/login-throttle`): too many recent failures refuse the attempt without
 * calling Better Auth. The throttle, the ban mapping, the loadActor lockout and the
 * generic error apply to both paths alike.
 */
export async function signIn(prev: SignInState, form: FormData): Promise<SignInState> {
  const rawIdentifier = form.get("identifier");
  const identifier =
    typeof rawIdentifier === "string" ? rawIdentifier.slice(0, MAX_IDENTIFIER) : "";
  const previous = prev?.attempt;
  const attempt =
    (typeof previous === "number" && Number.isSafeInteger(previous) ? previous : 0) + 1;
  const fail = (error: SignInErrorCode): SignInState => ({ error, identifier, attempt });

  const parsed = credentialsSchema.safeParse({
    identifier: rawIdentifier,
    password: form.get("password"),
  });
  if (!parsed.success) return fail("invalid");

  const requestHeaders = await headers();
  const outcome = await attemptSignIn(db, auth, {
    identifier: parsed.data.identifier,
    password: parsed.data.password,
    ip: clientIpFrom(requestHeaders),
    headers: requestHeaders,
  });
  if (!outcome.ok) return fail(signInErrorCode(outcome.failure));

  // Better Auth accepted the password, but the app may still lock the user out
  // (e.g. their center is inactive). Undo the session that was just created.
  const actor = await loadActor(db, outcome.userId);
  if (!actor) {
    await (await auth.$context).internalAdapter.deleteSession(outcome.token);
    // Clears the session cookies set above (nextCookies applies them to this response).
    await auth.api.signOut({ headers: requestHeaders });
    return fail("suspended");
  }

  (await cookies()).set(LOCALE_COOKIE, actor.locale, LOCALE_COOKIE_OPTIONS);

  // With JavaScript the form navigates itself (and plays its welcome over it).
  const target = signInTarget(actor, form.get("js") === "1");
  if (target) return target;
  // redirect() throws by design; keep it outside any try/catch.
  redirect(postSignInPath(actor));
}
