import { describe, expect, it, vi } from "vitest";
import { createScanQueue } from "@/components/attendance/scan-queue";

// A desk scanner can fire two cards ~100 ms apart while the first scan's round trip is still
// out: both must be processed, strictly in order, and none dropped.

type Deferred = { code: string; resolve: () => void; reject: (e: unknown) => void };

function setup() {
  const calls: Deferred[] = [];
  const run = vi.fn(
    (code: string) =>
      new Promise<void>((resolve, reject) => {
        calls.push({ code, resolve, reject });
      }),
  );
  return { calls, run, queue: createScanQueue(run) };
}

/** Lets queued promise callbacks run. */
const flush = () => new Promise<void>((r) => setTimeout(r, 0));

describe("scan queue", () => {
  it("runs A, then B only after A resolves", async () => {
    const { calls, run, queue } = setup();
    queue.push("A");
    queue.push("B");
    await flush();
    expect(run).toHaveBeenCalledTimes(1);
    expect(run).toHaveBeenLastCalledWith("A");

    calls[0].resolve();
    await flush();
    expect(run).toHaveBeenCalledTimes(2);
    expect(run).toHaveBeenLastCalledWith("B");
  });

  it("still runs B when A rejects", async () => {
    const { calls, run, queue } = setup();
    queue.push("A");
    queue.push("B");
    await flush();
    calls[0].reject(new Error("network"));
    await flush();
    expect(run.mock.calls.map((c) => c[0])).toEqual(["A", "B"]);
  });

  it("still runs B when A throws synchronously", async () => {
    const run = vi.fn((code: string) => {
      if (code === "A") throw new Error("boom");
      return Promise.resolve();
    });
    const queue = createScanQueue(run);
    queue.push("A");
    queue.push("B");
    await flush();
    expect(run.mock.calls.map((c) => c[0])).toEqual(["A", "B"]);
  });

  it("keeps a burst of five in order and drops none, with a push arriving mid-flight", async () => {
    const { calls, run, queue } = setup();
    for (const c of ["1", "2", "3"]) queue.push(c);
    await flush();
    calls[0].resolve();
    queue.push("4"); // arrives while 2 is out
    await flush();
    calls[1].resolve();
    await flush();
    queue.push("5");
    calls[2].resolve();
    await flush();
    calls[3].resolve();
    await flush();
    calls[4].resolve();
    await flush();
    expect(run.mock.calls.map((c) => c[0])).toEqual(["1", "2", "3", "4", "5"]);
  });

  it("starts at once when idle, and again after going idle", async () => {
    const { calls, run, queue } = setup();
    queue.push("A");
    await flush();
    expect(run).toHaveBeenCalledTimes(1);
    calls[0].resolve();
    await flush();
    queue.push("B");
    await flush();
    expect(run).toHaveBeenCalledTimes(2);
  });
});
