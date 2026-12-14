/**
 * The take screen's scan line (spec 2026-12-14-attendance-design §5.3). A desk scanner can
 * send two cards ~100 ms apart while the first scan's round trip is still out: each code runs
 * only after the one before it has settled, in the order pushed, and none is ever dropped.
 * A run that rejects (or throws) does not stop the line; `run` reports its own failures.
 */
export function createScanQueue(run: (code: string) => Promise<void>): { push(code: string): void } {
  let tail: Promise<void> = Promise.resolve();
  return {
    push(code: string) {
      tail = tail.then(() => run(code)).catch(() => undefined);
    },
  };
}
