import { readFileSync, existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { saveBlocker } from "@/lib/campaigns/builder-state";

const ready = {
  numbers: "ready" as const,
  typing: false,
  recipients: 3,
  tooMany: false,
  name: "x",
  message: "Hi",
  uploading: false,
};

describe("saving the builder", () => {
  it("is allowed with numbers, a name and a message", () => {
    expect(saveBlocker(ready)).toBeNull();
  });

  it("waits while the number reader loads, and while typing hasn't settled", () => {
    expect(saveBlocker({ ...ready, numbers: "loading" })).toBe("loadingNumbers");
    expect(saveBlocker({ ...ready, typing: true })).toBe("typing");
  });

  it("goes on after the reader failed to load: Egyptian numbers still count", () => {
    expect(saveBlocker({ ...ready, numbers: "failed" })).toBeNull();
    expect(saveBlocker({ ...ready, numbers: "failed", recipients: 0 })).toBe("noRecipients");
  });

  it("is blocked over the cap, without numbers, name or message, and during an upload", () => {
    expect(saveBlocker({ ...ready, tooMany: true })).toBe("tooMany");
    expect(saveBlocker({ ...ready, typedCut: true })).toBe("typedTooLong");
    expect(saveBlocker({ ...ready, numbers: "idle", recipients: 0 })).toBe("noRecipients");
    expect(saveBlocker({ ...ready, name: "  " })).toBe("noName");
    expect(saveBlocker({ ...ready, message: " " })).toBe("noMessage");
    expect(saveBlocker({ ...ready, uploading: true })).toBe("uploading");
    expect(saveBlocker({ ...ready, phones: [] })).toBe("noPhone");
    expect(saveBlocker({ ...ready, phones: ["p1"] })).toBeNull();
    expect(saveBlocker({ ...ready, phones: null })).toBeNull();
  });
});

/** The static imports of a module (`import type` and dynamic `import()` don't load code). */
function staticImports(source: string): string[] {
  const out: string[] = [];
  const re = /^\s*(?:import|export)\s+(?!type\b)(?:[^"';]*?\sfrom\s+)?["']([^"']+)["']/gm;
  for (const m of source.matchAll(re)) out.push(m[1]);
  return out;
}

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

function resolveLocal(spec: string, from: string): string | null {
  let base: string;
  if (spec.startsWith("@/")) base = join(root, "src", spec.slice(2));
  else if (spec.startsWith(".")) base = resolve(dirname(from), spec);
  else return null;
  for (const ext of ["", ".ts", ".tsx", "/index.ts", "/index.tsx"]) {
    const p = base + ext;
    if (existsSync(p) && /\.tsx?$/.test(p)) return p;
  }
  return null;
}

describe("the builder's bundle", () => {
  it("never loads libphonenumber-js statically: only international.ts imports it, and only dynamically", () => {
    const start = join(root, "src/components/campaigns/NewCampaignForm.tsx");
    const seen = new Set<string>();
    const packages = new Set<string>();
    const queue = [start];
    while (queue.length) {
      const file = queue.pop()!;
      if (seen.has(file)) continue;
      seen.add(file);
      const source = readFileSync(file, "utf8");
      // A server action module reaches the browser as a reference only.
      if (file !== start && /^\s*["']use server["']/.test(source)) continue;
      for (const spec of staticImports(source)) {
        const local = resolveLocal(spec, file);
        if (local) queue.push(local);
        else packages.add(spec);
      }
    }
    expect(seen.size).toBeGreaterThan(5);
    expect([...packages].filter((p) => p.startsWith("libphonenumber-js"))).toEqual([]);
    expect([...seen].map((f) => f.replace(/\\/g, "/")).filter((f) => f.endsWith("lib/campaigns/international.ts"))).toEqual([]);
    expect(readFileSync(join(root, "src/lib/campaigns/recipients.ts"), "utf8")).toContain('import("./international")');
  });
});
