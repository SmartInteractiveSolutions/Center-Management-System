import { config } from "dotenv";
import { Pool, neonConfig } from "@neondatabase/serverless";
import { drizzle } from "drizzle-orm/neon-serverless";
import ws from "ws";
import * as schema from "../src/db/schema";
import type { Db } from "../src/db/types";
import { seed } from "../src/db/seed";
import { demoWarning, readSeedConfig } from "../src/db/seed-env";
import { createAuth } from "../src/server/auth-config";
import { logServerError } from "../src/server/log";

config({ path: ".env.local" });

async function main() {
  // Validate everything (trimmed env, email and username rules, --demo opt-in) before touching the DB.
  const parsed = readSeedConfig(process.env, process.argv.slice(2));
  if (!parsed.ok) {
    console.error(parsed.error);
    process.exit(1);
  }
  const { databaseUrl, developer, demo } = parsed.config;

  neonConfig.webSocketConstructor = ws;
  const pool = new Pool({ connectionString: databaseUrl });
  try {
    const db = drizzle(pool, { schema }) as unknown as Db;
    const auth = createAuth(db, { withNextCookies: false });
    const result = await seed(db, auth, { developer, demo });
    console.log(`Seed complete (demo accounts: ${demo ? "yes" : "no"}).`);
    console.log(`  miami center id: ${result.miamiId}`);
    console.log(`  seouf center id: ${result.seoufId}`);
    console.log(`  developer user id: ${result.developerId}`);
    console.log("  No owner is seeded: sign in as the developer to create the owners' accounts.");
    if (demo) console.warn(`\n${demoWarning()}\n`);
  } finally {
    // Never let a failing pool.end() mask the original error.
    await pool.end().catch(() => {});
  }
}

main().catch((err: unknown) => {
  // Sanitized: never prints a Drizzle "Failed query ... params:" string (e.g. a password hash).
  logServerError("Seed failed", err);
  process.exit(1);
});
