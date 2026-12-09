import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const root = resolve(__dirname, "../..");
const FOLDERS = ["src/server/site", "src/components/site", "src/app/[lang]/(site)"];

function files(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) return files(p);
    return /\.tsx?$/.test(name) ? [p] : [];
  });
}

function specifiers(source: string): string[] {
  const out: string[] = [];
  const re = /(?:import|export)\s[^"';]*?from\s*["']([^"']+)["']|import\s*["']([^"']+)["']|import\(\s*["']([^"']+)["']\s*\)/g;
  for (const m of source.matchAll(re)) out.push(m[1] ?? m[2] ?? m[3]);
  return out;
}

describe("the public website's import boundary", () => {
  for (const folder of FOLDERS) {
    const found = files(resolve(root, folder));
    it(`${folder} never reaches the admin data layer`, () => {
      for (const f of found) {
        for (const s of specifiers(readFileSync(f, "utf8"))) {
          expect(s, `${f} imports ${s}`).not.toMatch(/^@\/server\/(setup|branches|scope|session|guard)/);
          expect(s, `${f} imports ${s}`).not.toMatch(/\.\.\/(setup|branches)\//);
        }
      }
    });
  }

  it("src/components/site only presents data: no @/db or @/server imports", () => {
    for (const f of files(resolve(root, "src/components/site"))) {
      for (const s of specifiers(readFileSync(f, "utf8"))) {
        expect(s, `${f} imports ${s}`).not.toMatch(/^@\/(db|server)(\/|$)/);
      }
    }
  });
});
