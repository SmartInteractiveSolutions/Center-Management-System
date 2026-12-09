import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: { tsconfigPaths: true },
  test: {
    environment: "node",
    include: ["tests/**/*.test.ts"],
    // Each DB test boots PGlite (WASM) and runs all migrations; auth tests also hash
    // passwords. Under parallel workers that can exceed the 5s default.
    testTimeout: 30_000,
    hookTimeout: 30_000,
    env: {
      // Test-only values; never used outside Vitest.
      BETTER_AUTH_SECRET: "test-only-secret-do-not-use-in-prod-0123456789",
      BETTER_AUTH_URL: "http://localhost:3000",
    },
  },
});
