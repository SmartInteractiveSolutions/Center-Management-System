import { and, count, eq, gt, lt } from "drizzle-orm";
import { loginAttempts } from "@/db/schema";
import type { Db } from "@/db/types";
import { normalizeUsername } from "@/lib/roles";

/**
 * DB-backed brute-force protection for the login server action.
 *
 * Better Auth's own rate limiter only runs in its HTTP router (and its default
 * storage is in-memory per instance), so it does nothing for `auth.api` calls on
 * serverless. This throttle counts FAILED attempts in `login_attempts`, keyed both by
 * the normalized login identifier (a username, or the developer's email) and by client
 * IP, over a sliding window.
 *
 * Pure (takes `db`, no Next.js or server-only imports) so it is tested on PGlite.
 */
export const LOGIN_THROTTLE = {
  windowMs: 15 * 60 * 1000,
  maxPerUsername: 5,
  maxPerIp: 20,
} as const;

/** `username` is the normalized login identifier: a username or an email. */
export type LoginAttemptKeys = { username: string; ip: string };

function userKey(username: string): string {
  return `user:${normalizeUsername(username)}`;
}

function ipKey(ip: string): string {
  return `ip:${ip}`;
}

function windowStart(now: Date): Date {
  return new Date(now.getTime() - LOGIN_THROTTLE.windowMs);
}

/** The client IP: first `x-forwarded-for` value, else `x-real-ip`, else "unknown". */
export function clientIpFrom(headers: Headers): string {
  const forwarded = headers.get("x-forwarded-for")?.split(",")[0]?.trim();
  if (forwarded) return forwarded;
  const realIp = headers.get("x-real-ip")?.trim();
  return realIp || "unknown";
}

async function failuresSince(db: Db, key: string, since: Date): Promise<number> {
  const [row] = await db
    .select({ n: count() })
    .from(loginAttempts)
    .where(and(eq(loginAttempts.key, key), gt(loginAttempts.createdAt, since)));
  return row?.n ?? 0;
}

/** True when the username or the IP has reached its failure limit within the window. */
export async function isLoginThrottled(
  db: Db,
  keys: LoginAttemptKeys,
  now: Date = new Date(),
): Promise<boolean> {
  const since = windowStart(now);
  const [byUser, byIp] = await Promise.all([
    failuresSince(db, userKey(keys.username), since),
    failuresSince(db, ipKey(keys.ip), since),
  ]);
  return byUser >= LOGIN_THROTTLE.maxPerUsername || byIp >= LOGIN_THROTTLE.maxPerIp;
}

/** Records one failed attempt (for the username and the IP) and prunes expired rows. */
export async function recordLoginFailure(
  db: Db,
  keys: LoginAttemptKeys,
  now: Date = new Date(),
): Promise<void> {
  await db.insert(loginAttempts).values([
    { key: userKey(keys.username), createdAt: now },
    { key: ipKey(keys.ip), createdAt: now },
  ]);
  // Opportunistic cleanup: nothing older than the window is ever counted again.
  await db.delete(loginAttempts).where(lt(loginAttempts.createdAt, windowStart(now)));
}

/** Forgets a username's failures after a successful sign-in (the IP's count stays). */
export async function clearLoginFailures(db: Db, username: string): Promise<void> {
  await db.delete(loginAttempts).where(eq(loginAttempts.key, userKey(username)));
}
