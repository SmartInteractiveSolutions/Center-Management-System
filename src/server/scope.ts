import { and, asc, eq, inArray, isNull, sql, type SQL } from "drizzle-orm";
import type { PgColumn } from "drizzle-orm/pg-core";
import { centers } from "@/db/schema";
import type { Db } from "@/db/types";
import { isAllCentersRole } from "@/lib/roles";
import type { Actor } from "./actor";
import type { Locale } from "@/i18n/config";
import { localName } from "@/i18n/local-name";
import { ForbiddenError, NotFoundError } from "@/lib/errors";
import { isUuid } from "@/lib/uuid";

/**
 * Center isolation. Pure (takes `db`, no Next.js or server-only imports); the
 * cookie-reading `getCenterScope()` lives in `@/server/session`.
 */

/** Cookie holding the developer's or owner's chosen scope: a center id or "all". */
export const CENTER_SCOPE_COOKIE = "saqr-center-scope";

declare const scopeBrand: unique symbol;

/**
 * Where the actor works: one center, or every non-deleted center. Branded so only
 * `resolveCenterScope` can build one; a hand-written object literal won't type-check.
 */
export type CenterScope = (
  { kind: "one"; centerId: string } | { kind: "all"; centerIds: readonly string[] }
) & { readonly [scopeBrand]: true };

export { isUuid };

/** Active, non-deleted centers by name for the developer's and owner's switcher; empty for everyone else. */
export async function listSwitchableCenters(
  db: Db,
  actor: Actor,
): Promise<{ id: string; name: string; nameEn: string | null }[]> {
  if (!isAllCentersRole(actor.role)) return [];
  return db
    .select({ id: centers.id, name: centers.name, nameEn: centers.nameEn })
    .from(centers)
    .where(and(eq(centers.active, true), isNull(centers.deletedAt)))
    .orderBy(asc(centers.name));
}

/**
 * The scope the actor works in.
 *
 * Only the all-centers roles (developer, owner) choose: `requested` must be the id of
 * an active, non-deleted center, otherwise (`'all'`, empty, malformed, unknown,
 * inactive, deleted) they see all non-deleted centers.
 * Everyone else is pinned to their own center and `requested` is ignored; a missing
 * or deleted own center is refused.
 */
export async function resolveCenterScope(
  db: Db,
  actor: Actor,
  requested?: string | null,
): Promise<CenterScope> {
  if (!isAllCentersRole(actor.role)) {
    // loadActor never yields this; never widen a center-bound role to "all".
    if (!actor.centerId) throw new ForbiddenError();
    const [own] = await db
      .select({ id: centers.id })
      .from(centers)
      .where(and(eq(centers.id, actor.centerId), isNull(centers.deletedAt)))
      .limit(1);
    if (!own) throw new ForbiddenError();
    return { kind: "one", centerId: own.id } as unknown as CenterScope;
  }

  // Postgres rejects a malformed uuid literal, so validate before querying.
  if (isUuid(requested)) {
    const [center] = await db
      .select({ id: centers.id })
      .from(centers)
      .where(and(eq(centers.id, requested), eq(centers.active, true), isNull(centers.deletedAt)))
      .limit(1);
    if (center) return { kind: "one", centerId: center.id } as unknown as CenterScope;
  }

  const rows = await db
    .select({ id: centers.id })
    .from(centers)
    .where(isNull(centers.deletedAt))
    .orderBy(asc(centers.name));
  return { kind: "all", centerIds: rows.map((r) => r.id) } as unknown as CenterScope;
}

/** WHERE condition restricting `column` to the scope; never `undefined`, and `false` for no centers. */
export function centerFilter(column: PgColumn, scope: CenterScope): SQL {
  if (scope.kind === "one") return eq(column, scope.centerId);
  return scope.centerIds.length === 0 ? sql`false` : inArray(column, [...scope.centerIds]);
}

/** The scope's branch names: null for all (or a missing center). */
export async function scopeCenter(
  db: Db,
  scope: CenterScope,
): Promise<{ name: string; nameEn: string | null } | null> {
  if (scope.kind === "all") return null;
  const [center] = await db
    .select({ name: centers.name, nameEn: centers.nameEn })
    .from(centers)
    .where(eq(centers.id, scope.centerId))
    .limit(1);
  return center ?? null;
}

/** The name to show for a scope: `allLabel` for all (or a missing center), else the localized center name. */
export async function scopeLabel(
  db: Db,
  scope: CenterScope,
  allLabel: string,
  locale: Locale,
): Promise<string> {
  const center = await scopeCenter(db, scope);
  return center ? localName(center, locale) : allLabel;
}

/**
 * Throws NotFoundError when a record belongs to a center outside the scope.
 * Not-found (rather than forbidden) avoids confirming that the id exists elsewhere.
 */
export function assertInScope(scope: CenterScope, recordCenterId: string): void {
  if (scope.kind === "one" && scope.centerId !== recordCenterId) {
    throw new NotFoundError();
  }
}

/** The center a write goes to; writes need a single center, never "all". */
export function requireWriteCenter(scope: CenterScope): string {
  if (scope.kind === "all") throw new ForbiddenError("chooseBranch");
  return scope.centerId;
}
