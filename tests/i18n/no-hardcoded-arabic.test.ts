import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { describe, expect, it } from "vitest";

const ARABIC = /[\u0600-\u06FF\u0750-\u077F\uFB50-\uFDFF\uFE70-\uFEFF]/;

/** Files allowed to hold Arabic text. Paths are relative to the repo root, with "/" separators. */
const ALLOWLIST = new Set([
  "src/db/seed.ts", // seed data (center and account names)
  "src/db/seed-env.ts", // seed CLI output
  "src/i18n/format.ts", // locale formatting data (the money suffix), not UI copy
]);

/**
 * Replaces // and block comments with spaces (newlines kept so line numbers hold).
 * String and template literals are respected, so "https://x" is not a comment.
 * JSX text is treated as code, so Arabic there is still reported.
 */
export function stripComments(src: string): string {
  let out = "";
  let i = 0;
  // Stack of open contexts: "tmpl" (template literal text), "expr" (a ${ } inside one), "brace".
  const stack: string[] = [];
  const top = () => stack[stack.length - 1];
  while (i < src.length) {
    const c = src[i];
    const n = src[i + 1];
    if (top() === "tmpl") {
      if (c === "\\") {
        out += c + (n ?? "");
        i += 2;
      } else if (c === "`") {
        stack.pop();
        out += c;
        i++;
      } else if (c === "$" && n === "{") {
        stack.push("expr");
        out += "${";
        i += 2;
      } else {
        out += c;
        i++;
      }
      continue;
    }
    if (c === "/" && n === "/") {
      while (i < src.length && src[i] !== "\n") {
        out += " ";
        i++;
      }
    } else if (c === "/" && n === "*") {
      const end = src.indexOf("*/", i + 2);
      const stop = end === -1 ? src.length : end + 2;
      for (; i < stop; i++) out += src[i] === "\n" ? "\n" : " ";
    } else if (c === '"' || c === "'") {
      // Ends at the matching quote or the line end (an apostrophe in JSX text is not a string).
      out += c;
      i++;
      while (i < src.length && src[i] !== c && src[i] !== "\n") {
        if (src[i] === "\\") {
          out += src[i] + (src[i + 1] ?? "");
          i += 2;
        } else {
          out += src[i++];
        }
      }
      if (src[i] === c) {
        out += c;
        i++;
      }
    } else if (c === "`") {
      stack.push("tmpl");
      out += c;
      i++;
    } else if (c === "{") {
      stack.push("brace");
      out += c;
      i++;
    } else if (c === "}") {
      if (stack.length) stack.pop();
      out += c;
      i++;
    } else {
      out += c;
      i++;
    }
  }
  return out;
}

function walk(dir: string, files: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, files);
    else if (/\.tsx?$/.test(name)) files.push(p);
  }
  return files;
}

// Arabic test fixtures are built from code points so this file is itself clean.
const AR = String.fromCharCode(0x0633, 0x0644, 0x0627, 0x0645);

describe("stripComments", () => {
  it("ignores Arabic in line and block comments", () => {
    const src = `// ${AR}\n/* ${AR}\n${AR} */\nconst a = 1;`;
    expect(ARABIC.test(stripComments(src))).toBe(false);
    expect(stripComments(src).split("\n")).toHaveLength(4);
  });
  it("catches Arabic in strings, templates and JSX text", () => {
    expect(ARABIC.test(stripComments(`const a = "${AR}"; // x`))).toBe(true);
    expect(ARABIC.test(stripComments("const a = `x ${f(`" + AR + "`)}`;"))).toBe(true);
    expect(ARABIC.test(stripComments(`<p>${AR}</p>`))).toBe(true);
    expect(ARABIC.test(stripComments(`<p>it's ${AR}</p>`))).toBe(true);
  });
  it("does not start a comment at // inside a string", () => {
    const src = `const u = "https://x"; const t = "${AR}";`;
    expect(ARABIC.test(stripComments(src))).toBe(true);
    const tmpl = "const u = `https://x/${a}`; const t = '" + AR + "';";
    expect(ARABIC.test(stripComments(tmpl))).toBe(true);
  });
});

describe("no hard-coded Arabic outside dictionaries", () => {
  it("finds no Arabic-script characters in src/**/*.ts(x) code", () => {
    const root = process.cwd();
    const hits: string[] = [];
    for (const file of walk(join(root, "src"))) {
      const rel = relative(root, file).split(sep).join("/");
      if (ALLOWLIST.has(rel)) continue;
      const lines = stripComments(readFileSync(file, "utf8")).split("\n");
      lines.forEach((line, idx) => {
        if (ARABIC.test(line)) hits.push(`${rel}:${idx + 1}`);
      });
    }
    expect(hits, `Arabic text outside the dictionaries:\n${hits.join("\n")}`).toEqual([]);
  });
});
