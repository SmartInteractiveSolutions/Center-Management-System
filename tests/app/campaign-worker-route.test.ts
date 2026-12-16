import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The real route runs; the batch, the wake-up and `after` are replaced.
const h = vi.hoisted(() => ({
  runWorkerBatch: vi.fn(),
  kickWorker: vi.fn(),
  logServerError: vi.fn(),
  purgeFinishedMedia: vi.fn(),
  afters: [] as (() => unknown)[],
}));

vi.mock("server-only", () => ({}));
vi.mock("@/db/client", () => ({ db: { fake: "db" } }));
vi.mock("@/server/log", () => ({ logServerError: h.logServerError }));
vi.mock("@/server/campaigns/worker", () => ({
  BATCH_BUDGET_MS: 38_000,
  KICK_WAIT_MS: 3_000,
  runWorkerBatch: h.runWorkerBatch,
  kickWorker: h.kickWorker,
}));
vi.mock("@/server/campaigns/media-cleanup", () => ({ purgeFinishedMedia: h.purgeFinishedMedia }));
// `after` needs a request scope; here it only records the callback, run by the test.
vi.mock("next/server", () => ({ after: (fn: () => unknown) => h.afters.push(fn) }));

import { POST, maxDuration } from "@/app/api/campaigns/worker/route";

const SECRET = "cron-secret-for-tests-0123456789";
const CENTER = "6f1c2b3a-4d5e-4f60-8a7b-1c2d3e4f5a6b";

const call = (body: unknown = { centerId: CENTER }, auth: string | null = `Bearer ${SECRET}`) =>
  POST(
    new Request("http://localhost/api/campaigns/worker", {
      method: "POST",
      headers: { "Content-Type": "application/json", ...(auth === null ? {} : { authorization: auth }) },
      body: typeof body === "string" ? body : JSON.stringify(body),
    }),
  );

const batch = (over: Record<string, unknown> = {}) => ({
  sent: 3,
  more: false,
  leased: true,
  backoff: false,
  onlyQueued: false,
  ...over,
});

type Step = { result: unknown; ms?: number };

/**
 * Calls the route, then runs its `after` callback under fake timers: each batch takes the next
 * step (the last one repeats), moving time on by its `ms`. Resolves with when each batch started
 * and when `kickWorker` ran (ms after the request), or null.
 */
async function run(body: unknown, ...steps: Step[]): Promise<{ batches: number[]; kickedAt: number | null }> {
  const start = Date.now();
  const batches: number[] = [];
  h.runWorkerBatch.mockImplementation(async () => {
    const step = steps[Math.min(batches.length, steps.length - 1)];
    batches.push(Date.now() - start);
    vi.advanceTimersByTime(step.ms ?? 0);
    if (step.result instanceof Error) throw step.result;
    return step.result;
  });
  let kickedAt: number | null = null;
  h.kickWorker.mockImplementation(async () => {
    kickedAt = Date.now() - start;
  });
  h.afters.length = 0;
  expect((await call(body)).status).toBe(202);
  const done = Promise.resolve(h.afters[0]());
  await vi.advanceTimersByTimeAsync(400_000);
  await done;
  return { batches, kickedAt };
}

const DONE: Step = { result: batch() };

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers();
  h.afters.length = 0;
  vi.stubEnv("CRON_SECRET", SECRET);
  h.runWorkerBatch.mockResolvedValue(batch());
  h.kickWorker.mockResolvedValue(undefined);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

describe("POST /api/campaigns/worker", () => {
  it("allows 300 seconds", () => {
    expect(maxDuration).toBe(300);
  });

  it("is a 401 without the secret, or with a wrong one, and runs nothing", async () => {
    expect((await call(undefined, null)).status).toBe(401);
    expect((await call(undefined, "Bearer wrong")).status).toBe(401);
    expect((await call(undefined, SECRET)).status).toBe(401);
    vi.stubEnv("CRON_SECRET", "");
    expect((await call(undefined, "Bearer ")).status).toBe(401);
    expect(h.afters).toHaveLength(0);
    expect(h.runWorkerBatch).not.toHaveBeenCalled();
  });

  it("is a 400 without a branch id", async () => {
    expect((await call({})).status).toBe(400);
    expect((await call({ centerId: "nope" })).status).toBe(400);
    expect((await call("not json")).status).toBe(400);
    expect(h.afters).toHaveLength(0);
  });

  it("answers 202 at once and runs the batch after the response, within the 38 s budget", async () => {
    const res = await call();
    expect(res.status).toBe(202);
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    expect(h.runWorkerBatch).not.toHaveBeenCalled();
    expect(h.afters).toHaveLength(1);
    await h.afters[0]();
    expect(h.runWorkerBatch).toHaveBeenCalledTimes(1);
    const [db, centerId, deps] = h.runWorkerBatch.mock.calls[0];
    expect(db).toEqual({ fake: "db" });
    expect(centerId).toBe(CENTER);
    expect(deps.budgetMs).toBe(38_000);
    expect(h.kickWorker).not.toHaveBeenCalled();
  });

  it("clears finished campaigns' files after a batch it held, and only then", async () => {
    await run(undefined, DONE);
    expect(h.purgeFinishedMedia).toHaveBeenCalledExactlyOnceWith({ fake: "db" }, CENTER);
    await run(undefined, { result: batch({ leased: false }) });
    expect(h.purgeFinishedMedia).toHaveBeenCalledTimes(1);
  });

  it("with more to send, runs the next batch itself 4 s later, without a wake-up", async () => {
    const r = await run(undefined, { result: batch({ more: true }), ms: 20_000 }, DONE);
    expect(r).toEqual({ batches: [0, 24_000], kickedAt: null });
  });

  it("stops without more work, or when the branch was busy", async () => {
    expect(await run(undefined, DONE)).toEqual({ batches: [0], kickedAt: null });
    const busy = { result: batch({ more: true, leased: false, sent: 0 }) };
    expect(await run(undefined, busy)).toEqual({ batches: [0], kickedAt: null });
  });

  it("backs off 30 s after a 429 or an outage", async () => {
    const r = await run(undefined, { result: batch({ more: true, backoff: true }), ms: 2_000 }, DONE);
    expect(r.batches).toEqual([0, 32_000]);
  });

  it("wakes a new run once another full batch wouldn't fit, always inside the limit", async () => {
    const full = await run(undefined, { result: batch({ more: true }), ms: 38_000 });
    expect(full).toEqual({ batches: [0, 42_000, 84_000, 126_000, 168_000], kickedAt: 210_000 });
    expect(h.kickWorker).toHaveBeenCalledExactlyOnceWith(CENTER, { failures: 0, queuedRounds: 0 });
    // Whatever each batch takes (its overrun and the longest pause too), the wake-up fits in 285 s.
    for (const ms of [0, 7_000, 23_000, 41_000, 48_000]) {
      for (const over of [{}, { backoff: true }]) {
        const r = await run(undefined, { result: batch({ more: true, ...over }), ms });
        expect(r.kickedAt).toBeLessThanOrEqual(282_000);
        expect(r.batches.at(-1)! + 48_000).toBeLessThan(285_000);
      }
    }
  });

  it("with only results to wait for, looks every 30 s, at most 20 rounds in a row", async () => {
    const waiting = { result: batch({ more: true, onlyQueued: true }), ms: 1_000 };
    const r = await run(undefined, waiting);
    expect(r.batches.slice(0, 3)).toEqual([0, 31_000, 62_000]);
    expect(h.kickWorker).toHaveBeenLastCalledWith(CENTER, { failures: 0, queuedRounds: r.batches.length });

    expect((await run({ centerId: CENTER, queuedRounds: 19 }, waiting)).batches).toEqual([0, 31_000]);
    expect(await run({ centerId: CENTER, queuedRounds: 20 }, waiting)).toEqual({ batches: [0], kickedAt: null });
  });

  it("a batch that throws is logged and retried after 5 s, at most 3 failing rounds in a row", async () => {
    const boom = { result: new Error("boom"), ms: 1_000 };
    expect(await run(undefined, boom)).toEqual({ batches: [0, 6_000, 12_000], kickedAt: null });
    expect(h.logServerError).toHaveBeenCalledTimes(4);
    expect(String(h.logServerError.mock.calls[3][1])).toContain("stopped after 3 failing rounds");
    // A batch that works in between starts the count again.
    expect((await run(undefined, boom, boom, { result: batch({ more: true }) }, boom)).batches).toHaveLength(6);
  });

  it("ignores counters that aren't small whole numbers", async () => {
    const r = await run({ centerId: CENTER, failures: "2", queuedRounds: -4 }, { result: new Error("boom") });
    expect(r.batches).toHaveLength(3);
  });
});
