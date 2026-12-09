import type { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { migrationsFolder } from "./test-db";

type Journal = { entries: { idx: number }[] };

/**
 * Migrates `client` up to and including migration `lastIdx`, so a test can insert data
 * in an older shape before running the rest with the real folder. Copies `drizzle/` to
 * a temp dir whose `_journal.json` lists only entries `0..lastIdx`.
 */
export async function migrateTo(client: PGlite, lastIdx: number): Promise<void> {
  const dir = await mkdtemp(join(tmpdir(), "saqr-migrate-to-"));
  try {
    await cp(migrationsFolder, dir, { recursive: true });
    const journalPath = join(dir, "meta", "_journal.json");
    const journal = JSON.parse(await readFile(journalPath, "utf8")) as Journal;
    if (!journal.entries.some((e) => e.idx === lastIdx)) {
      throw new Error(`no migration with idx ${lastIdx}`);
    }
    journal.entries = journal.entries.filter((e) => e.idx <= lastIdx);
    await writeFile(journalPath, JSON.stringify(journal, null, 2));
    await migrate(drizzle(client), { migrationsFolder: dir });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
