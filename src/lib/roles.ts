import { localizePath, type Locale } from "@/i18n/config";

export type Role = "developer" | "owner" | "manager" | "staff" | "student" | "parent";

export const ROLES: readonly Role[] = [
  "developer",
  "owner",
  "manager",
  "staff",
  "student",
  "parent",
] as const;

/**
 * Roles that belong to no center and work across all of them: the developer (the
 * platform maintainer) and the owner. Everyone else is pinned to exactly one center.
 */
export function isAllCentersRole(role: Role): boolean {
  return role === "developer" || role === "owner";
}

/** Only the developer and the owner create, edit and switch branches on and off. */
export function canManageBranches(actor: { role: Role }): boolean {
  return actor.role === "developer" || actor.role === "owner";
}

/** Usernames are stored and compared trimmed and lowercased. */
export function normalizeUsername(raw: string): string {
  return raw.trim().toLowerCase();
}

/**
 * A valid stored username: 3–30 chars of a-z, 0-9, `_` or `.` (Better Auth's username
 * plugin rules, applied to the already-normalized, lowercase value).
 */
export function isValidUsername(normalized: string): boolean {
  return /^[a-z0-9_.]{3,30}$/.test(normalized);
}

/**
 * Usernames shaped like a student (`m000123`) or parent (`m01012345678`) login, with the
 * optional `_2`-`_9` collision suffix. Kept for those logins, so staff can't take them.
 */
export function isReservedAccountUsername(normalized: string): boolean {
  return /^[a-z]{1,3}\d{6,15}(_[2-9])?$/.test(normalized);
}

export type Area = "admin" | "student" | "parent";

export function areaOf(role: Role): Area {
  switch (role) {
    case "developer":
    case "owner":
    case "manager":
    case "staff":
      return "admin";
    case "student":
      return "student";
    case "parent":
      return "parent";
  }
}

export function homePathFor(role: Role): "/admin" | "/student" | "/parent" {
  return `/${areaOf(role)}`;
}

export function canEnterArea(role: Role, area: Area): boolean {
  return areaOf(role) === area;
}

/**
 * Where someone who can already get in belongs: their home, or the login page when not
 * signed in. Used by the login page to send a signed-in visitor on (`/ar` and `/en` are
 * the public website now and redirect no one).
 */
export function landingFor(actor: { role: Role } | null): string {
  return actor ? homePathFor(actor.role) : "/login";
}

/** Where a successful sign-in lands: the actor's home, in their saved language. */
export function postSignInPath(actor: { role: Role; locale: Locale }): string {
  return localizePath(actor.locale, homePathFor(actor.role));
}
