import { existsSync, readdirSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { describe, expect, it } from "vitest";

const APP = join(process.cwd(), "src", "app");

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = join(dir, name);
    return statSync(full).isDirectory() ? walk(full) : [full];
  });
}

// Vercel Workflow's own routes are written at build time (not in git): nothing to check there.
const files = walk(APP)
  .map((f) => relative(APP, f).split(sep).join("/"))
  .filter((f) => !f.startsWith(".well-known/workflow/"));
const base = (f: string) => f.slice(f.lastIndexOf("/") + 1);
const stem = (f: string) => base(f).replace(/\.(tsx|ts|jsx|js|mdx)$/, "");

const ROUTE_FILES = new Set(["page", "layout", "error", "not-found", "loading", "template", "default"]);
// global-not-found is deliberately absent: every URL reaches [lang] (via the proxy or
// [...rest]), so it could never be served.
const ROOT_ONLY = new Set(["global-error.tsx"]);

describe("app routes", () => {
  it("has the root layout under [lang] and none at the app root", () => {
    expect(existsSync(join(APP, "[lang]", "layout.tsx"))).toBe(true);
    expect(existsSync(join(APP, "layout.tsx"))).toBe(false);
  });

  it("puts every page, layout, error and not-found under [lang]/", () => {
    const special = files.filter((f) => ROUTE_FILES.has(stem(f)));
    expect(special.length).toBeGreaterThan(0);
    for (const f of special) expect(f.startsWith("[lang]/"), f).toBe(true);
  });

  it("keeps only global-error at the app root", () => {
    for (const f of ROOT_ONLY) expect(files, f).toContain(f);
    const globals = files.filter((f) => stem(f).startsWith("global-") && /\.(tsx|ts|jsx|js)$/.test(f));
    for (const f of globals) expect(ROOT_ONLY.has(f), f).toBe(true);
  });

  it("keeps route handlers under api/ only", () => {
    const routes = files.filter((f) => stem(f) === "route");
    expect(routes.length).toBeGreaterThan(0);
    for (const f of routes) expect(f.startsWith("api/"), f).toBe(true);
  });
});
