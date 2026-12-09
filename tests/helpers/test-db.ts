import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { fileURLToPath } from "node:url";
import * as schema from "@/db/schema";
import type { Db } from "@/db/types";

export const migrationsFolder = fileURLToPath(new URL("../../drizzle", import.meta.url));

/** The migrated data directory, built once per test file (module instance). */
let template: Promise<Blob | File> | undefined;

async function buildTemplate(): Promise<Blob | File> {
  const client = new PGlite();
  await migrate(drizzle(client, { schema }), { migrationsFolder });
  const dump = await client.dumpDataDir("none");
  await client.close();
  return dump;
}

/** A fresh, migrated PGlite database, booted from the per-file template. */
export async function createTestDb(): Promise<Db> {
  template ??= buildTemplate();
  const client = new PGlite({ loadDataDir: await template });
  const db = drizzle(client, { schema });
  // The PGlite driver type differs from the generic PgDatabase; both share the same query API.
  return db as unknown as Db;
}

export async function closeTestDb(db: Db): Promise<void> {
  await (db as unknown as { $client: PGlite }).$client.close();
}
