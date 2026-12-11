import { asc, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { socialLinks, SOCIAL_LINK_KINDS } from "@/db/schema";
import type { Db } from "@/db/types";
import { ForbiddenError, NotFoundError } from "@/lib/errors";
import { hasAllPermissions } from "@/lib/permissions";
import { isUuid } from "@/lib/uuid";
import { recordActivity } from "../activity";
import type { Actor } from "../actor";
import { parseInput } from "../validate";

export type SocialLinkKind = (typeof SOCIAL_LINK_KINDS)[number];

export type SocialLink = {
  id: string;
  label: string;
  url: string;
  kind: SocialLinkKind;
  sortOrder: number;
};

const MAX = { label: 60, url: 500 } as const;

/** An https address with a host and no embedded sign-in; `http:`, `javascript:` and `data:` fail. */
function isHttpsUrl(raw: string): boolean {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return false;
  }
  return u.protocol === "https:" && u.hostname !== "" && !u.username && !u.password;
}

const schema = z.object({
  label: z.string("required").trim().min(1, "required").max(MAX.label, "tooLong"),
  url: z.string("required").trim().min(1, "required").max(MAX.url, "tooLong").refine(isHttpsUrl, "httpsUrl"),
  kind: z.enum(SOCIAL_LINK_KINDS, "invalid"),
});

/** Owner, manager and developer write links, whatever a staff member was granted (the Settings section shows to the same roles). */
function assertCanManage(actor: Actor): void {
  if (!hasAllPermissions(actor.role)) throw new ForbiddenError();
}

const ordered = [asc(socialLinks.sortOrder), asc(socialLinks.createdAt), asc(socialLinks.id)] as const;

/** Every link in the order the owner set. Public: needs no actor. */
export async function listSocialLinks(db: Db): Promise<SocialLink[]> {
  const rows = await db
    .select({
      id: socialLinks.id,
      label: socialLinks.label,
      url: socialLinks.url,
      kind: socialLinks.kind,
      sortOrder: socialLinks.sortOrder,
    })
    .from(socialLinks)
    .orderBy(...ordered);
  return rows.map((r) => ({ ...r, kind: r.kind as SocialLinkKind }));
}

/** Adds a link at the end of the list. */
export async function createSocialLink(db: Db, actor: Actor, input: unknown): Promise<{ id: string }> {
  assertCanManage(actor);
  const data = parseInput(schema, input, { maxLengths: MAX });
  return db.transaction(async (tx) => {
    // Serialises creates, so two of them never take the same position.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext('social_links'))`);
    const [{ next }] = await tx
      .select({ next: sql<number>`coalesce(max(${socialLinks.sortOrder}), -1) + 1` })
      .from(socialLinks);
    const [row] = await tx
      .insert(socialLinks)
      .values({ ...data, sortOrder: Number(next) })
      .returning({ id: socialLinks.id });
    await recordActivity(tx, {
      actor,
      centerId: null,
      action: "social_link.create",
      entity: "socialLink",
      entityId: row.id,
      details: { label: data.label, kind: data.kind },
    });
    return row;
  });
}

export async function updateSocialLink(db: Db, actor: Actor, id: string, input: unknown): Promise<void> {
  assertCanManage(actor);
  if (!isUuid(id)) throw new NotFoundError();
  const data = parseInput(schema, input, { maxLengths: MAX });
  await db.transaction(async (tx) => {
    const updated = await tx
      .update(socialLinks)
      .set({ ...data, updatedAt: new Date() })
      .where(eq(socialLinks.id, id))
      .returning({ id: socialLinks.id });
    if (updated.length === 0) throw new NotFoundError();
    await recordActivity(tx, {
      actor,
      centerId: null,
      action: "social_link.update",
      entity: "socialLink",
      entityId: id,
      details: { label: data.label, kind: data.kind },
    });
  });
}

export async function deleteSocialLink(db: Db, actor: Actor, id: string): Promise<void> {
  assertCanManage(actor);
  if (!isUuid(id)) throw new NotFoundError();
  await db.transaction(async (tx) => {
    const [gone] = await tx
      .delete(socialLinks)
      .where(eq(socialLinks.id, id))
      .returning({ label: socialLinks.label, kind: socialLinks.kind });
    if (!gone) throw new NotFoundError();
    await recordActivity(tx, {
      actor,
      centerId: null,
      action: "social_link.delete",
      entity: "socialLink",
      entityId: id,
      details: { label: gone.label, kind: gone.kind },
    });
  });
}

/**
 * Swaps a link with its neighbour above or below, in one transaction. The list is renumbered
 * 0..n-1 around the swap, so equal `sort_order` values (ties) still end up in the new order.
 * Moving the first link up, or the last one down, changes nothing and records nothing.
 */
export async function moveSocialLink(
  db: Db,
  actor: Actor,
  id: string,
  direction: "up" | "down",
): Promise<void> {
  assertCanManage(actor);
  if (!isUuid(id)) throw new NotFoundError();
  await db.transaction(async (tx) => {
    const rows = await tx
      .select({ id: socialLinks.id, sortOrder: socialLinks.sortOrder, label: socialLinks.label })
      .from(socialLinks)
      .orderBy(...ordered)
      .for("update");
    const at = rows.findIndex((r) => r.id === id);
    if (at === -1) throw new NotFoundError();
    const to = direction === "up" ? at - 1 : at + 1;
    if (to < 0 || to >= rows.length) return;
    const next = [...rows];
    [next[at], next[to]] = [next[to], next[at]];
    for (const [i, row] of next.entries()) {
      if (row.sortOrder === i) continue;
      await tx
        .update(socialLinks)
        .set({ sortOrder: i, updatedAt: new Date() })
        .where(eq(socialLinks.id, row.id));
    }
    await recordActivity(tx, {
      actor,
      centerId: null,
      action: "social_link.move",
      entity: "socialLink",
      entityId: id,
      details: { label: rows[at].label, direction },
    });
  });
}
