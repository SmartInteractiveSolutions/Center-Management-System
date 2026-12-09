import { getTableConfig, PgTable } from "drizzle-orm/pg-core";
import { is } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import * as schema from "@/db/schema";
import { BRANCH_TABLE_EXCEPTIONS, BRANCH_TABLES } from "@/server/branches/registry";

const withCenterId = (Object.values(schema) as unknown[])
  .filter((v): v is PgTable => is(v, PgTable))
  .map((t) => getTableConfig(t))
  .filter((c) => c.columns.some((col) => col.name === "center_id"))
  .map((c) => c.name);

describe("branch table registry", () => {
  it("covers every table with a center_id", () => {
    const known = new Set([...BRANCH_TABLES.map((t) => t.name), ...Object.keys(BRANCH_TABLE_EXCEPTIONS)]);
    const missing = withCenterId.filter((n) => !known.has(n));
    expect(missing, `tables missing from BRANCH_TABLES or BRANCH_TABLE_EXCEPTIONS: ${missing.join(", ")}`).toEqual([]);
  });

  it("lists no table twice or in both places", () => {
    const names = BRANCH_TABLES.map((t) => t.name);
    expect(new Set(names).size).toBe(names.length);
    expect(names.filter((n) => n in BRANCH_TABLE_EXCEPTIONS)).toEqual([]);
  });

  it("names real tables whose center column is center_id", () => {
    for (const t of BRANCH_TABLES) {
      expect(getTableConfig(t.table).name).toBe(t.name);
      expect(t.centerColumn.name).toBe("center_id");
    }
  });
});
