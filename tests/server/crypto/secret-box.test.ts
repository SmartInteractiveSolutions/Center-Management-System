import { afterEach, describe, expect, it, vi } from "vitest";
import { openSecret, sealSecret } from "@/server/crypto/secret-box";

vi.mock("server-only", () => ({}));

const FAKE = "fake-token-123|abcDEF";

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("secret box", () => {
  it("round-trips, in the v1.<iv>.<tag>.<cipher> shape, without the plain text", () => {
    const sealed = sealSecret(FAKE);
    expect(sealed).toMatch(/^v1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/);
    expect(sealed).not.toContain(FAKE);
    expect(openSecret(sealed)).toBe(FAKE);
    expect(openSecret(sealSecret("توكن عربي"))).toBe("توكن عربي");
  });

  it("two seals of the same text differ", () => {
    const a = sealSecret(FAKE);
    const b = sealSecret(FAKE);
    expect(a).not.toBe(b);
    expect(a.split(".")[1]).not.toBe(b.split(".")[1]);
    expect(openSecret(a)).toBe(openSecret(b));
  });

  it("a tampered tag, cipher text or shape throws, without echoing the secret", () => {
    const [v, iv, tag, body] = sealSecret(FAKE).split(".");
    const flip = (s: string) => {
      const buf = Buffer.from(s, "base64url");
      buf[0] ^= 1;
      return buf.toString("base64url");
    };
    for (const bad of [
      [v, iv, flip(tag), body].join("."),
      [v, iv, tag, flip(body)].join("."),
      [v, flip(iv), tag, body].join("."),
      ["v2", iv, tag, body].join("."),
      [v, iv, tag].join("."),
      "",
    ]) {
      let err: unknown;
      try {
        openSecret(bad);
      } catch (e) {
        err = e;
      }
      expect(err).toBeInstanceOf(Error);
      expect((err as Error).message).not.toContain(FAKE);
    }
  });

  it("a value sealed under another BETTER_AUTH_SECRET does not open", () => {
    const sealed = sealSecret(FAKE);
    vi.stubEnv("BETTER_AUTH_SECRET", "another-test-only-secret-0123456789abcdef");
    expect(() => openSecret(sealed)).toThrow();
  });

  it("throws when BETTER_AUTH_SECRET is missing", () => {
    const sealed = sealSecret(FAKE);
    vi.stubEnv("BETTER_AUTH_SECRET", "");
    expect(() => sealSecret(FAKE)).toThrow(/BETTER_AUTH_SECRET/);
    expect(() => openSecret(sealed)).toThrow(/BETTER_AUTH_SECRET/);
    vi.stubEnv("BETTER_AUTH_SECRET", undefined);
    expect(() => sealSecret(FAKE)).toThrow(/BETTER_AUTH_SECRET/);
  });
});
