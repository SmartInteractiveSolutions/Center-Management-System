import { config } from "dotenv";
import { Pool, neonConfig } from "@neondatabase/serverless";
import { drizzle } from "drizzle-orm/neon-serverless";
import ws from "ws";
import * as schema from "../src/db/schema";
import type { Db } from "../src/db/types";
import { purgeDeletedBranches } from "../src/server/branches/deletion";
import { logServerError } from "../src/server/log";
import { purgeTermCleanups } from "../src/server/students/term-cleanup";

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
    // The branches and the new-term clean-ups are purged independently: one failing never
    // stops the other.
    let failedStep = false;
    try {
      const { purged } = await purgeDeletedBranches(db);
      if (purged.length === 0) console.log("No branches are due for purging.");
      for (const b of purged) console.log(`Purged branch: ${b.name}`);
    } catch (err) {
      failedStep = true;
      logServerError("Branch purge failed", err);
    }
    try {
      const { purged, failed } = await purgeTermCleanups(db);
      console.log(`Purged new-term clean-ups: ${purged}`);
      if (failed > 0) {
        failedStep = true;
        console.error(`New-term clean-ups that failed (they are retried next run): ${failed}`);
      }
    } catch (err) {
      failedStep = true;
      logServerError("New-term clean-up purge failed", err);
    }
    if (failedStep) process.exitCode = 1;
  } finally {
    await pool.end().catch(() => {});
  }
}

main().catch((err) => {
  logServerError("Purge failed", err);
  process.exit(1);
});
