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

/**
 * Turns for calls that replace each other's answers: `take()` starts one and returns whether it
 * is still the newest. `end()` makes every turn taken so far old (the screen was left).
 */
export function createTurns() {
  let newest = 0;
  return {
    take: (): (() => boolean) => {
      const id = ++newest;
      return () => id === newest;
    },
    end: (): void => {
      newest++;
    },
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
