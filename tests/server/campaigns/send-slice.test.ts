import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Db } from "@/db/types";
import type { WorkerBatchResult } from "@/server/campaigns/worker";

const h = vi.hoisted(() => ({ runWorkerBatch: vi.fn(), purgeFinishedMedia: vi.fn(), logServerError: vi.fn() }));

vi.mock("server-only", () => ({}));
vi.mock("@/server/log", () => ({ logServerError: h.logServerError }));
vi.mock("@/server/campaigns/worker", () => ({ BATCH_BUDGET_MS: 38_000, runWorkerBatch: h.runWorkerBatch }));
vi.mock("@/server/campaigns/media-cleanup", () => ({ purgeFinishedMedia: h.purgeFinishedMedia }));

import { runSendSlice } from "@/server/campaigns/send-slice";

const db = { fake: "db" } as unknown as Db;
const CENTER = "6f1c2b3a-4d5e-4f60-8a7b-1c2d3e4f5a6b";

const batch = (over: Partial<WorkerBatchResult> = {}): WorkerBatchResult => ({
  sent: 3,
  more: false,
  leased: true,
  backoff: false,
  onlyQueued: false,
  ...over,
});
type Step = { result: WorkerBatchResult | Error; ms?: number };

/** One slice with scripted batches (the last repeats), each moving time on by its `ms`. */
async function run(...steps: Step[]) {
  const start = Date.now();
  const starts: number[] = [];
  h.runWorkerBatch.mockImplementation(async () => {
    const step = steps[Math.min(starts.length, steps.length - 1)];
    starts.push(Date.now() - start);
    vi.advanceTimersByTime(step.ms ?? 0);
    if (step.result instanceof Error) throw step.result;
    return step.result;
  });
  let endedAt = -1;
  const pending = runSendSlice(db, CENTER).then((r) => {
    endedAt = Date.now() - start;
    return r;
  });
  await vi.advanceTimersByTimeAsync(400_000);
  return { result: await pending, starts, endedAt };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers();
});
afterEach(() => vi.useRealTimers());

describe("runSendSlice", () => {
  it("runs one batch for the branch within the 38 s budget, and says when nothing is left", async () => {
    const r = await run({ result: batch() });
    expect(r.result).toEqual({ end: "done", worked: true });
    expect(h.runWorkerBatch).toHaveBeenCalledExactlyOnceWith(db, CENTER, { budgetMs: 38_000 });
  });

  it("with more to send, runs the next batch itself 4 s later", async () => {
    const r = await run({ result: batch({ more: true }), ms: 20_000 }, { result: batch() });
    expect(r.starts).toEqual([0, 24_000]);
    expect(r.result.end).toBe("done");
  });

  it("stops after about 3 minutes, whatever each batch takes, with more to send", async () => {
    const full = await run({ result: batch({ more: true }), ms: 38_000 });
    expect(full.starts).toEqual([0, 42_000, 84_000, 126_000]);
    expect(full.result).toEqual({ end: "more", worked: true });
    for (const ms of [0, 7_000, 23_000, 41_000, 48_000]) {
      const r = await run({ result: batch({ more: true }), ms });
      // A step is sure of 240 s on Vercel; the slice must end well inside that.
      expect(r.starts.at(-1)! + 48_000).toBeLessThanOrEqual(200_000);
      expect(r.endedAt).toBeLessThanOrEqual(200_000);
    }
  });

  it("leaves the longer waits to the workflow: a backoff, results, a busy branch", async () => {
    expect((await run({ result: batch({ more: true, backoff: true }) })).result.end).toBe("backoff");
    expect((await run({ result: batch({ more: true, onlyQueued: true }) })).result.end).toBe("waiting");
    const busy = await run({ result: batch({ more: true, leased: false, sent: 0 }) });
    expect(busy.result).toEqual({ end: "busy", worked: false });
    expect(busy.starts).toEqual([0]);
  });

  it("is done when the branch has no connection or is deleted (nothing held, nothing left)", async () => {
    expect((await run({ result: batch({ leased: false, more: false }) })).result.end).toBe("done");
  });

  it("clears finished campaigns' files after each batch it held, and only then", async () => {
    await run({ result: batch({ more: true }) }, { result: batch() });
    expect(h.purgeFinishedMedia).toHaveBeenCalledTimes(2);
    expect(h.purgeFinishedMedia).toHaveBeenCalledWith(db, CENTER);
    h.purgeFinishedMedia.mockClear();
    await run({ result: batch({ leased: false, more: true }) });
    expect(h.purgeFinishedMedia).not.toHaveBeenCalled();
  });

  it("a batch that throws is logged and ends the slice, never thrown on", async () => {
    const first = await run({ result: new Error("boom") });
    expect(first.result).toEqual({ end: "failed", worked: false });
    expect(h.logServerError).toHaveBeenCalledTimes(1);
    const later = await run({ result: batch({ more: true }) }, { result: new Error("boom") });
    expect(later.result).toEqual({ end: "failed", worked: true });
    expect(later.starts).toHaveLength(2);
  });
});
