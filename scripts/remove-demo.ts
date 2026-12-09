import { config } from "dotenv";
import { Pool, neonConfig } from "@neondatabase/serverless";
import { drizzle } from "drizzle-orm/neon-serverless";
import ws from "ws";
import * as schema from "../src/db/schema";
import type { Db } from "../src/db/types";
import { removeDemoAccounts } from "../src/db/remove-demo";
import { createAuth } from "../src/server/auth-config";
import { logServerError } from "../src/server/log";

config({ path: ".env.local" });

async function main() {
  const databaseUrl = process.env.DATABASE_URL?.trim();
  if (!databaseUrl) {
    console.error("DATABASE_URL is not set.");
    process.exit(1);
  }
  neonConfig.webSocketConstructor = ws;
  const pool = new Pool({ connectionString: databaseUrl });
  try {
    const db = drizzle(pool, { schema }) as unknown as Db;
    const auth = createAuth(db, { withNextCookies: false });
    const { removed, kept } = await removeDemoAccounts(db, auth);
    console.log(`Removed: ${removed.length ? removed.join(", ") : "none"}`);
    console.log(`Kept (password changed): ${kept.length ? kept.join(", ") : "none"}`);
  } finally {
    await pool.end().catch(() => {});
  }
}

main().catch((err) => {
  logServerError("Remove demo failed", err);
  process.exit(1);
});
