import { isReservedAccountUsername } from "@/lib/roles";

/** Better Auth's username plugin limits (see `isValidUsername`). */
const MIN = 3;
const MAX = 30;

/**
 * The hidden username's stem for a staff account made with an email (never shown; the
 * account signs in with the email). The email's local part, lowercased, with every run of
 * characters a username can't hold turned into `_`, cut to 30 and padded to 3. A stem
 * shaped like a student or parent login gets `_staff`, so it never takes one.
 */
export function usernameBaseFromEmail(email: string): string {
  const at = email.lastIndexOf("@");
  const local = (at === -1 ? email : email.slice(0, at)).trim().toLowerCase();
  let base = local.replace(/[^a-z0-9_.]+/g, "_").slice(0, MAX);
  if (!/[a-z0-9]/.test(base)) base = "staff";
  base = base.padEnd(MIN, "_");
  if (isReservedAccountUsername(base)) base = `${base}_staff`.slice(0, MAX);
  return base;
}

/**
 * The n-th username to try (n >= 1): the stem itself, then `esraa2`, `esraa3`, ... A stem
 * ending in a digit takes `_2`, so `ab12345` never grows into a student-like `ab123452`.
 * Always 30 characters or fewer.
 */
export function usernameCandidate(base: string, n: number): string {
  if (n <= 1) return base;
  const digits = String(n);
  let stem = base.slice(0, MAX - digits.length);
  if (/\d$/.test(stem)) stem = `${stem.slice(0, MAX - digits.length - 1)}_`;
  return stem + digits;
}
