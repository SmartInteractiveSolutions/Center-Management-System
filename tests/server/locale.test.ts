import { beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb } from "../helpers/test-db";
import { centers, user } from "@/db/schema";
import type { Db } from "@/db/types";
import { setUserLocale } from "@/server/locale";

describe("setUserLocale", () => {
  let db: Db;

  beforeEach(async () => {
    db = await createTestDb();
    const [c] = await db
      .insert(centers)
      .values({ code: "miami", name: "ميامي", codePrefix: "M" })
      .returning({ id: centers.id });
    for (const id of ["a", "b"])
      await db
        .insert(user)
        .values({ id, name: id, email: `${id}@users.saqr.local`, username: id, role: "staff", centerId: c.id });
  });

  async function localeOf(id: string) {
    const [r] = await db.select({ locale: user.locale }).from(user).where(eq(user.id, id));
    return r.locale;
  }

  it("changes only that user's row", async () => {
    await setUserLocale(db, "a", "en");
    expect(await localeOf("a")).toBe("en");
    expect(await localeOf("b")).toBe("ar");
  });
});
