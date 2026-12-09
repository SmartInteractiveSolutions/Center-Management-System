import { describe, expect, it } from "vitest";
import ar from "@/i18n/dictionaries/ar.json";
import en from "@/i18n/dictionaries/en.json";

const KEYS = [
  "greeting",
  "viewing",
  "numbers.title",
  "numbers.empty",
  "sessions.title",
  "sessions.empty",
  "rooms.title",
  "rooms.empty",
  "rooms.waiting",
  "sessions.room",
  "payments.title",
  "payments.empty",
] as const;

function pick(dict: unknown, path: string): unknown {
  return path
    .split(".")
    .reduce<unknown>((n, k) => (n as Record<string, unknown> | undefined)?.[k], dict);
}

function leaves(node: unknown): string[] {
  if (node !== null && typeof node === "object") return Object.values(node).flatMap(leaves);
  return [String(node)];
}

describe("dashboard copy", () => {
  for (const [name, dict] of [
    ["ar", ar],
    ["en", en],
  ] as const) {
    it(`${name} has every dashboard key`, () => {
      const d = (dict as Record<string, unknown>).dashboard;
      for (const k of KEYS) expect(typeof pick(d, k), k).toBe("string");
    });
    it(`${name} has non-empty waiting and session row copy`, () => {
      const d = (dict as Record<string, unknown>).dashboard;
      expect((pick(d, "rooms.waiting") as string).trim().length).toBeGreaterThan(0);
      expect((pick(d, "sessions.room") as string).trim().length).toBeGreaterThan(0);
    });
    it(`${name} dashboard values carry no digits outside placeholders`, () => {
      const d = (dict as Record<string, unknown>).dashboard;
      for (const v of leaves(d)) expect(v.replace(/\{\w+\}/g, ""), v).not.toMatch(/[0-9٠-٩]/);
    });
  }
});
