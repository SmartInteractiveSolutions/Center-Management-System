import type { ActionResult } from "./action-result";

/**
 * Runs overlapping async calls (a scan, then another before the first answered) and says of
 * each answer whether it is still the newest call's, so a slow first answer never wins.
 */
export function createLatest() {
  let newest = 0;
  return async <T>(work: () => Promise<T>): Promise<{ current: boolean; value: T }> => {
    const id = ++newest;
    const value = await work();
    return { current: id === newest, value };
  };
}

/** A Server Action call that never throws: a network failure (offline) is the generic `unknown` error. */
export async function settledAction<T>(call: () => Promise<ActionResult<T>>): Promise<ActionResult<T>> {
  try {
    return await call();
  } catch {
    return { ok: false, error: { code: "unknown" } };
  }
}
