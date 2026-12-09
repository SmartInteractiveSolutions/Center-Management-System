import { config } from "dotenv";
import { Pool, neonConfig } from "@neondatabase/serverless";
import { drizzle } from "drizzle-orm/neon-serverless";
import ws from "ws";
import * as schema from "../src/db/schema";
import type { Db } from "../src/db/types";
import { purgeDeletedBranches } from "../src/server/branches/deletion";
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
    const { purged } = await purgeDeletedBranches(db);
    if (purged.length === 0) console.log("No branches are due for purging.");
    for (const b of purged) console.log(`Purged branch: ${b.name}`);
  } finally {
    await pool.end().catch(() => {});
  }
}

main().catch((err) => {
  logServerError("Purge failed", err);
  process.exit(1);
});
