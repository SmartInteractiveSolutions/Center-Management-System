import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";

const SRC = join(process.cwd(), "src");
/** An old key as a string literal in any quote style: '…', "…" or `…`. */
const OLD_KEY =
  /(["'`])(settings\.manage|accounts\.manage|groups\.manage|attendance\.take|payments\.collect|payments\.void|charges\.manage|exams\.manage|grades\.enter|reports\.financial|reports\.attendance|logs\.view|students\.create)\1/;

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(path);
    return /\.(ts|tsx)$/.test(entry.name) ? [path] : [];
  });
}

describe("permission keys in use", () => {
  it("the pattern catches every quote style", () => {
    for (const q of [`"`, `'`, "`"]) expect(OLD_KEY.test(`can(a, ${q}settings.manage${q})`)).toBe(true);
    expect(OLD_KEY.test(`can(a, "settings.manage')`)).toBe(false);
    expect(OLD_KEY.test(`can(a, "levels.view")`)).toBe(false);
  });

  it("no source file names an old coarse permission key", () => {
    const files = sourceFiles(SRC);
    expect(files.length).toBeGreaterThan(0);
    const offenders = files
      .filter((file) => OLD_KEY.test(readFileSync(file, "utf8")))
      .map((file) => relative(process.cwd(), file));
    expect(offenders).toEqual([]);
  });
});
