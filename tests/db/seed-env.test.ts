import { describe, expect, it } from "vitest";
import { DEMO_USERNAMES } from "@/db/seed";
import { demoWarning, readSeedConfig } from "@/db/seed-env";
import { isValidUsername } from "@/lib/roles";

const base = {
  DATABASE_URL: "postgres://example.invalid/db",
  DEV_EMAIL: "dev@example.com",
  DEV_USERNAME: "dev",
  DEV_PASSWORD: "dev-pass-1",
  DEV_NAME: "المطوّر",
};

describe("isValidUsername", () => {
  it.each(["abc", "ahmed.ali", "user_01", "a".repeat(30)])("accepts %j", (u) => {
    expect(isValidUsername(u)).toBe(true);
  });

  it.each(["ab", "a".repeat(31), "owner@example.com", "ahmed ali", "ahmed-ali", "أحمد", "Owner"])(
    "rejects %j",
    (u) => {
      expect(isValidUsername(u)).toBe(false);
    },
  );
});

describe("readSeedConfig", () => {
  it("reads and trims the env values and normalizes the developer email and username", () => {
    const result = readSeedConfig(
      {
        DATABASE_URL: `  ${base.DATABASE_URL}\n`,
        DEV_EMAIL: " Dev.Main@Example.COM ",
        DEV_USERNAME: " Dev.Main ",
        DEV_PASSWORD: " dev-pass-1 ",
        DEV_NAME: " المطوّر ",
      },
      [],
    );
    expect(result).toEqual({
      ok: true,
      config: {
        databaseUrl: base.DATABASE_URL,
        developer: {
          email: "dev.main@example.com",
          username: "dev.main",
          password: "dev-pass-1",
          name: "المطوّر",
        },
        demo: false,
      },
    });
  });

  it("no longer accepts OWNER_* in place of DEV_*", () => {
    const result = readSeedConfig(
      {
        DATABASE_URL: base.DATABASE_URL,
        OWNER_USERNAME: "owner",
        OWNER_PASSWORD: "owner-pass-1",
        OWNER_NAME: "المالك",
      },
      [],
    );
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toContain("DEV_EMAIL");
  });

  it.each(["DATABASE_URL", "DEV_EMAIL", "DEV_USERNAME", "DEV_PASSWORD", "DEV_NAME"])(
    "treats a missing or whitespace-only %s as missing",
    (name) => {
      for (const value of [undefined, "", "   \t"]) {
        const result = readSeedConfig({ ...base, [name]: value }, []);
        expect(result.ok).toBe(false);
        if (!result.ok) expect(result.error).toContain(name);
      }
    },
  );

  it("rejects a short DEV_PASSWORD", () => {
    const result = readSeedConfig({ ...base, DEV_PASSWORD: "12345" }, []);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toContain("DEV_PASSWORD");
  });

  it.each([
    "dev",
    "dev@",
    "@example.com",
    "dev @example.com",
    "dev@example",
    `${"a".repeat(64)}@${"b".repeat(63)}.${"c".repeat(63)}.${"d".repeat(63)}.com`,
  ])("rejects the invalid DEV_EMAIL %j", (email) => {
    const result = readSeedConfig({ ...base, DEV_EMAIL: email }, []);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toContain("DEV_EMAIL must be a valid email address");
  });

  it.each(["dev@example.com", "ab", "ahmed ali", "أحمد"])(
    "rejects the DEV_USERNAME %j with an English and Arabic hint",
    (username) => {
      const result = readSeedConfig({ ...base, DEV_USERNAME: username }, []);
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error).toContain("DEV_USERNAME must be 3–30 chars: a-z, 0-9, _ or .");
        expect(result.error).toContain("not an email");
        expect(result.error).toMatch(/[؀-ۿ]/);
      }
    },
  );

  it("refuses --demo without SEED_ALLOW_DEMO=1", () => {
    for (const allow of [undefined, "", "0", "yes", "true"]) {
      const result = readSeedConfig({ ...base, SEED_ALLOW_DEMO: allow }, ["--demo"]);
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.error).toContain("SEED_ALLOW_DEMO=1");
    }
  });

  it("allows --demo with SEED_ALLOW_DEMO=1 (trimmed)", () => {
    const result = readSeedConfig({ ...base, SEED_ALLOW_DEMO: " 1 " }, ["--demo"]);
    expect(result.ok && result.config.demo).toBe(true);
  });

  it("ignores SEED_ALLOW_DEMO without --demo", () => {
    const result = readSeedConfig({ ...base, SEED_ALLOW_DEMO: "1" }, []);
    expect(result.ok && result.config.demo).toBe(false);
  });
});

describe("demoWarning", () => {
  it("lists every demo username and says they share a public password", () => {
    const text = demoWarning();
    for (const username of DEMO_USERNAMES) expect(text).toContain(username);
    expect(text).toMatch(/public password/i);
    expect(text).toMatch(/remove|ban/i);
  });
});
