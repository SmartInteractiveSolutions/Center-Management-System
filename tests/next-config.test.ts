import { PHASE_PRODUCTION_SERVER } from "next/constants";
import { beforeAll, describe, expect, it } from "vitest";
import type { NextConfig } from "next";
import config from "../next.config";

// `withWorkflow` turns the config into a function; what Next reads is what it returns.
let nextConfig: NextConfig;
beforeAll(async () => {
  nextConfig = await config(PHASE_PRODUCTION_SERVER, { defaultConfig: {} });
});

describe("next.config headers", () => {
  it("forbids framing on every route (X-Frame-Options + CSP frame-ancestors only)", async () => {
    const rules = (await nextConfig.headers?.()) ?? [];
    const all = rules.find((r) => r.source === "/:path*");
    expect(all).toBeDefined();
    expect(all!.headers).toEqual(
      expect.arrayContaining([
        { key: "X-Frame-Options", value: "DENY" },
        { key: "Content-Security-Policy", value: "frame-ancestors 'none'" },
      ]),
    );
  });
});

describe("next.config flags", () => {
  it("keeps Cache Components on", () => {
    expect(nextConfig.cacheComponents).toBe(true);
  });
});
