import { eq } from "drizzle-orm";
import { centers, permissionSets, user } from "@/db/schema";
import type { Db } from "@/db/types";
import {
  PERMISSIONS,
  hasAllPermissions,
  staffGrants,
  type Permission,
  type PermissionHolder,
} from "@/lib/permissions";
import { DEFAULT_LOCALE, isLocale, type Locale } from "@/i18n/config";
import { ROLES, isAllCentersRole, type Role } from "@/lib/roles";
import { loginEmail } from "./auth-users";

/**
 * The signed-in user as the server sees them for authorization.
 *
 * This module is pure (takes `db`, no Next.js or server-only imports) so tests can
 * use it. The request-bound `getActor()` / `requireArea()` live in `@/server/session`.
 */
export interface Actor extends PermissionHolder {
  userId: string;
  name: string;
  username: string;
  /** The email they sign in with; null when they have only a username (synthetic address). */
  email: string | null;
  /** Null only for the all-centers roles (developer, owner). */
  centerId: string | null;
  /** Saved interface language; a bad stored value reads as the default. */
  locale: Locale;
}

function isRole(value: string): value is Role {
  return (ROLES as readonly string[]).includes(value);
}

/** A ban blocks unless it has an expiry that is already in the past. */
function isBanned(banned: boolean | null, banExpires: Date | null, now: Date): boolean {
  if (!banned) return false;
  return banExpires == null || banExpires > now;
}

/**
 * Loads the actor for `userId`, or `null` when they must not get in: missing user,
 * active ban, unknown role, or (for every role but the developer and the owner) a
 * missing, inactive or deleted center. Deactivating a center therefore locks out its manager,
 * staff, students and parents, never the developer or the owner.
 *
 * A staff member holds exactly their permission set's cells, read on every call, so an
 * edited set applies on the next request. No set, or another branch's set, grants nothing (R13).
 */
export async function loadActor(db: Db, userId: string): Promise<Actor | null> {
  const [row] = await db
    .select({
      id: user.id,
      name: user.name,
      username: user.username,
      email: user.email,
      role: user.role,
      banned: user.banned,
      banExpires: user.banExpires,
      centerId: user.centerId,
      centerActive: centers.active,
      centerDeletedAt: centers.deletedAt,
      locale: user.locale,
      setId: permissionSets.id,
      setCenterId: permissionSets.centerId,
      setPermissions: permissionSets.permissions,
    })
    .from(user)
    .leftJoin(centers, eq(user.centerId, centers.id))
    .leftJoin(permissionSets, eq(user.permissionSetId, permissionSets.id))
    .where(eq(user.id, userId))
    .limit(1);

  if (!row) return null;
  if (isBanned(row.banned, row.banExpires, new Date())) return null;
  if (!isRole(row.role)) return null;
  const role = row.role;

  if (isAllCentersRole(role)) {
    // The DB CHECK guarantees this; fail closed if it ever doesn't hold.
    if (row.centerId !== null) return null;
  } else if (row.centerId === null || row.centerActive !== true || row.centerDeletedAt !== null) {
    return null;
  }

  let permissions: ReadonlySet<Permission>;
  if (hasAllPermissions(role)) {
    permissions = new Set(PERMISSIONS);
  } else if (role === "staff") {
    const set =
      row.setId === null ? null : { centerId: row.setCenterId, permissions: row.setPermissions ?? [] };
    permissions = staffGrants(row.centerId, set);
  } else {
    permissions = new Set();
  }

  return {
    userId: row.id,
    name: row.name,
    username: row.username,
    email: loginEmail(row.email),
    role,
    centerId: row.centerId,
    locale: isLocale(row.locale) ? row.locale : DEFAULT_LOCALE,
    permissions,
  };
}
