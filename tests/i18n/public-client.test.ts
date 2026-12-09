import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import ar from "@/i18n/dictionaries/ar.json";
import en from "@/i18n/dictionaries/en.json";
import { PUBLIC_CLIENT_SECTIONS, publicClientDictionary } from "@/i18n/public-client";

const root = resolve(__dirname, "../..");

describe("publicClientDictionary (the root layout's provider payload)", () => {
  for (const [locale, dict] of [
    ["ar", ar],
    ["en", en],
  ] as const) {
    it(`keeps exactly PUBLIC_CLIENT_SECTIONS of the ${locale} client dictionary, unchanged`, () => {
      const payload = publicClientDictionary(dict.client);
      expect(Object.keys(payload).sort()).toEqual([...PUBLIC_CLIENT_SECTIONS].sort());
      for (const section of PUBLIC_CLIENT_SECTIONS) {
        expect(payload[section]).toEqual(dict.client[section]);
      }
    });

    it(`leaves out every admin section of the ${locale} client dictionary`, () => {
      const payload = publicClientDictionary(dict.client);
      const serialized = JSON.stringify(payload);
      const admin = Object.keys(dict.client).filter(
        (k) => !(PUBLIC_CLIENT_SECTIONS as readonly string[]).includes(k),
      );
      expect(admin).toEqual(
        expect.arrayContaining(["groups", "staff", "branches", "teachers", "rooms", "errors"]),
      );
      for (const section of admin) expect(payload).not.toHaveProperty(section);
      // The fee label, the clearest admin word: never in the public payload.
      expect(serialized).not.toContain(dict.client.groups.monthlyFee);
    });
  }

  it("names only sections the client dictionary has", () => {
    for (const section of PUBLIC_CLIENT_SECTIONS) expect(en.client).toHaveProperty(section);
  });

  it("is what the root layout hands its provider", () => {
    const layout = readFileSync(resolve(root, "src/app/[lang]/layout.tsx"), "utf8");
    expect(layout).toMatch(/<PublicI18nProvider\b[^>]*t=\{publicClientDictionary\(dict\.client\)\}/);
    expect(layout).not.toMatch(/t=\{dict\.client\}/);
  });
});
