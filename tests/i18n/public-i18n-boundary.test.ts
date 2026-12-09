import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Pages outside the admin get only the public part of the client dictionary
 * (`PUBLIC_CLIENT_SECTIONS`), so no code they can reach may call `useI18n()`, which
 * promises the full one. Instead of a hand-kept list, this walks the real import graph:
 * it starts from every file under `src/app` except `(admin)` and follows each `@/` and
 * relative import (type-only imports are skipped: they never run). A new public page or
 * component is covered the day it is imported, and an admin component pulled into a
 * public page fails here rather than at runtime.
 */

const root = resolve(__dirname, "../..");
const SRC = resolve(root, "src");
const APP = resolve(SRC, "app");
const ADMIN = resolve(APP, "[lang]", "(admin)");
/** Defines `useI18n`; every other mention is a use. */
const PROVIDER = resolve(SRC, "i18n", "I18nProvider.tsx");

function files(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) return files(p);
    return /\.tsx?$/.test(name) ? [p] : [];
  });
}

/** The modules a file loads at runtime: static, side-effect and dynamic imports and re-exports. */
function runtimeSpecifiers(source: string): string[] {
  const out: string[] = [];
  const re =
    /(?:import|export)(\s+type)?\s[^"';]*?from\s*["']([^"']+)["']|import\s*["']([^"']+)["']|import\(\s*["']([^"']+)["']\s*\)/g;
  for (const m of source.matchAll(re)) {
    if (m[1]) continue;
    out.push(m[2] ?? m[3] ?? m[4]);
  }
  return out;
}

function resolveImport(from: string, spec: string): string | null {
  let base: string;
  if (spec.startsWith("@/")) base = join(SRC, spec.slice(2));
  else if (spec.startsWith(".")) base = resolve(dirname(from), spec);
  else return null; // a package
  for (const p of [base, `${base}.ts`, `${base}.tsx`, join(base, "index.ts"), join(base, "index.tsx")]) {
    if (/\.tsx?$/.test(p) && existsSync(p) && statSync(p).isFile()) return p;
  }
  return null; // JSON, CSS and the like
}

function publicGraph(): Set<string> {
  const entries = files(APP).filter((f) => !f.startsWith(ADMIN + sep));
  const seen = new Set<string>();
  const queue = [...entries];
  while (queue.length > 0) {
    const file = queue.pop()!;
    if (seen.has(file)) continue;
    seen.add(file);
    for (const spec of runtimeSpecifiers(readFileSync(file, "utf8"))) {
      const next = resolveImport(file, spec);
      if (next && !seen.has(next)) queue.push(next);
    }
  }
  return seen;
}

const rel = (f: string) => relative(root, f).split(sep).join("/");

describe("public pages read only the public client dictionary", () => {
  const graph = publicGraph();
  const reachable = new Set([...graph].map(rel));

  it("the walk reaches the public client components and stays out of the admin's", () => {
    for (const f of [
      "src/app/[lang]/layout.tsx",
      "src/app/[lang]/error.tsx",
      "src/app/[lang]/login/login-form.tsx",
      "src/app/[lang]/(site)/layout.tsx",
      "src/components/site/SiteHeader.tsx",
      "src/components/shell/ThemeToggle.tsx",
      "src/components/shell/LanguageSwitch.tsx",
      "src/components/ui/sonner.tsx",
    ]) {
      expect(reachable, f).toContain(f);
    }
    for (const f of [
      "src/components/shell/AppShell.tsx",
      "src/components/groups/GroupForm.tsx",
      "src/components/staff/NewAccountDialog.tsx",
      "src/components/ui/dialog.tsx",
    ]) {
      expect(reachable, f).not.toContain(f);
    }
  });

  it("no file a public page can reach uses useI18n()", () => {
    const offenders = [...graph]
      .filter((f) => f !== PROVIDER && /\buseI18n\b/.test(readFileSync(f, "utf8")))
      .map(rel);
    expect(offenders).toEqual([]);
  });
});
