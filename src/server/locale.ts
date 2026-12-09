import { eq } from "drizzle-orm";
import { user } from "@/db/schema";
import type { Db } from "@/db/types";
import type { Locale } from "@/i18n/config";

/** Saves `userId`'s interface language. Pure (takes `db`) so tests can use it. */
export async function setUserLocale(db: Db, userId: string, locale: Locale): Promise<void> {
  await db.update(user).set({ locale }).where(eq(user.id, userId));
}
