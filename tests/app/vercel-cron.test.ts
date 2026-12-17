import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// Vercel's cron calls each path with GET and `Authorization: Bearer $CRON_SECRET`. A path
// that names no route would be a silent 404 every day, and nothing would ever be erased.

const root = join(__dirname, "..", "..");
const config = JSON.parse(readFileSync(join(root, "vercel.json"), "utf8")) as {
  crons?: { path: string; schedule: string }[];
};

describe("vercel.json crons", () => {
  it("runs the purge job daily at 03:00 UTC and closes forgotten sessions at 22:00 UTC (Cairo midnight in winter), then creates the month's fees at 22:30 UTC", () => {
    expect(config.crons).toEqual([
      { path: "/api/cron/purge-branches", schedule: "0 3 * * *" },
      { path: "/api/cron/close-sessions", schedule: "0 22 * * *" },
      { path: "/api/cron/monthly-charges", schedule: "30 22 * * *" },
    ]);
  });

  it.each(config.crons ?? [])("$path is an existing route file with a GET handler", ({ path }) => {
    expect(path).toMatch(/^\/api\/[a-z0-9/-]+$/);
    const file = join(root, "src", "app", ...path.slice(1).split("/"), "route.ts");
    expect(existsSync(file), file).toBe(true);
    expect(readFileSync(file, "utf8")).toMatch(/export async function GET\(/);
  });
});
