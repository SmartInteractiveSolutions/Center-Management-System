import { and, eq } from "drizzle-orm";
import { account, user } from "@/db/schema";
import { DEMO_PASSWORD, DEMO_USERNAMES } from "@/db/seed";
import type { Db } from "@/db/types";
import type { Auth } from "@/server/auth-config";

/**
 * Deletes the demo accounts, but only those still using the public demo password: an
 * account whose password was changed is kept (someone is really using it). Users that
 * don't exist are skipped. Permissions and sessions go with the user (cascade).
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
  return { removed, kept };
}
