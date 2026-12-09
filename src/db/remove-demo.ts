import { and, eq, inArray, notExists } from "drizzle-orm";
import { account, centers, permissionSets, user } from "@/db/schema";
import { DEMO_PASSWORD, DEMO_PERMISSION_SET, DEMO_USERNAMES } from "@/db/seed";
import type { Db } from "@/db/types";
import type { Auth } from "@/server/auth-config";

/**
 * Deletes the demo accounts, but only those still using the public demo password: an
 * account whose password was changed is kept (someone is really using it). Users that
 * don't exist are skipped. Permissions and sessions go with the user (cascade). The demo
 * permission set is deleted once nobody holds it.
 */
export async function removeDemoAccounts(
  db: Db,
  auth: Auth,
): Promise<{ removed: string[]; kept: string[] }> {
  const ctx = await auth.$context;
  const removed: string[] = [];
  const kept: string[] = [];
  for (const username of DEMO_USERNAMES) {
    const [row] = await db
      .select({ id: user.id, hash: account.password })
      .from(user)
      .leftJoin(account, and(eq(account.userId, user.id), eq(account.providerId, "credential")))
      .where(eq(user.username, username));
    if (!row) continue;
    const isDemo = row.hash
      ? await ctx.password.verify({ hash: row.hash, password: DEMO_PASSWORD })
      : false;
    if (!isDemo) {
      kept.push(username);
      continue;
    }
    await db.delete(user).where(eq(user.id, row.id));
    removed.push(username);
  }
  await db
    .delete(permissionSets)
    .where(
      and(
        eq(permissionSets.name, DEMO_PERMISSION_SET.name),
        inArray(
          permissionSets.centerId,
          db.select({ id: centers.id }).from(centers).where(eq(centers.code, DEMO_PERMISSION_SET.center)),
        ),
        notExists(db.select({ id: user.id }).from(user).where(eq(user.permissionSetId, permissionSets.id))),
      ),
    );
  return { removed, kept };
}
