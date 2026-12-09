import { describe, expect, it } from "vitest";
import ar from "@/i18n/dictionaries/ar.json";
import en from "@/i18n/dictionaries/en.json";

function leaves(node: unknown, prefix = ""): Array<[string, unknown]> {
  if (node !== null && typeof node === "object") {
    return Object.entries(node).flatMap(([k, v]) => leaves(v, prefix ? `${prefix}.${k}` : k));
  }
  return [[prefix, node]];
}

const arLeaves = new Map(leaves(ar));
const enLeaves = new Map(leaves(en));
const placeholders = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();

describe("dictionaries", () => {
  it("ar and en have identical key paths", () => {
    expect([...arLeaves.keys()].sort()).toEqual([...enLeaves.keys()].sort());
  });
  it("no value is empty", () => {
    for (const map of [arLeaves, enLeaves])
      for (const [path, v] of map) {
        expect(typeof v, path).toBe("string");
        expect((v as string).trim().length, path).toBeGreaterThan(0);
      }
  });
  it("every {placeholder} in ar exists in en and vice versa", () => {
    for (const [path, v] of arLeaves)
      expect(placeholders(v as string), path).toEqual(placeholders(enLeaves.get(path) as string));
  });
  it("no value looks like a permission key", () => {
    const keyLike = /[a-z]+[A-Za-z]*\.(view|add|edit|delete)/;
    for (const map of [arLeaves, enLeaves])
      for (const [path, v] of map) expect(v as string, path).not.toMatch(keyLike);
  });
});
