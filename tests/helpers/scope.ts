import { resolveCenterScope, type CenterScope } from "@/server/scope";
import type { Fixture } from "./fixtures";

/** A real scope for tests: resolved for the fixture's developer, never cast. */
export function testScope(fx: Fixture, centerId: string | "all"): Promise<CenterScope> {
  return resolveCenterScope(fx.db, fx.developer, centerId);
}
