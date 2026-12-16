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

/**
 * Calls the route, then runs its `after` callback under fake timers, moving time on by
 * `batchMs` while the batch runs. Resolves with when (ms after the request) `kickWorker` ran,
 * or null.
 */
async function round(body: unknown, result: unknown, batchMs = 0): Promise<number | null> {
  const start = Date.now();
  h.runWorkerBatch.mockImplementation(async () => {
    vi.advanceTimersByTime(batchMs);
    if (result instanceof Error) throw result;
    return result;
  });
  let kickedAt: number | null = null;
  h.kickWorker.mockImplementation(async () => {
    kickedAt = Date.now() - start;
  });
  const res = await call(body);
  expect(res.status).toBe(202);
  expect(h.afters).toHaveLength(1);
  const done = Promise.resolve(h.afters[0]());
  await vi.advanceTimersByTimeAsync(60_000);
  await done;
  return kickedAt;
}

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
  it("allows 60 seconds", () => {
    expect(maxDuration).toBe(60);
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
    expect(deps.budgetMs).toBeLessThanOrEqual(38_000);
    expect(deps.budgetMs).toBeGreaterThan(37_000);
    expect(h.kickWorker).not.toHaveBeenCalled();
  });

  it("clears finished campaigns' files after a batch it held, and only then", async () => {
    await round({ centerId: CENTER }, batch());
    expect(h.purgeFinishedMedia).toHaveBeenCalledExactlyOnceWith({ fake: "db" }, CENTER);
    h.afters.length = 0;
    await round({ centerId: CENTER }, batch({ leased: false }));
    expect(h.purgeFinishedMedia).toHaveBeenCalledTimes(1);
  });

  it("the budget counts from the request, not from when the batch starts", async () => {
    await call();
    vi.advanceTimersByTime(10_000);
    await h.afters[0]();
    expect(h.runWorkerBatch.mock.calls[0][2].budgetMs).toBe(28_000);
  });

  it("with more to send, wakes itself 4 s after the batch with fresh counters", async () => {
    expect(await round({ centerId: CENTER, failures: 2, queuedRounds: 5 }, batch({ more: true }), 20_000)).toBe(24_000);
    expect(h.kickWorker).toHaveBeenCalledWith(CENTER, {});
  });

  it("after a full batch the 4 s pause still fits under 46 s", async () => {
    expect(await round(undefined, batch({ more: true }), 38_500)).toBe(42_500);
  });

  it("does not wake itself without more work, or when the branch was busy", async () => {
    expect(await round(undefined, batch({ more: false }))).toBeNull();
    h.afters.length = 0;
    expect(await round(undefined, batch({ more: true, leased: false, sent: 0 }))).toBeNull();
  });

  it("backs off 30 s after a 429 or an outage", async () => {
    expect(await round(undefined, batch({ more: true, backoff: true }), 2_000)).toBe(32_000);
    expect(h.kickWorker).toHaveBeenCalledWith(CENTER, {});
  });

  it("shortens a pause that wouldn't fit, so the wake-up still goes out by 43 s", async () => {
    // 30 s backoff after a 20 s batch: shortened to 23 s.
    expect(await round(undefined, batch({ more: true, backoff: true }), 20_000)).toBe(43_000);
    expect(h.kickWorker).toHaveBeenLastCalledWith(CENTER, {});
    // The 4 s pause after a 40 s batch: 3 s.
    h.afters.length = 0;
    expect(await round(undefined, batch({ more: true }), 40_000)).toBe(43_000);
    // Only results to wait for, after a 35 s batch: 8 s, and the round still counts.
    h.afters.length = 0;
    expect(await round(undefined, batch({ more: true, onlyQueued: true }), 35_000)).toBe(43_000);
    expect(h.kickWorker).toHaveBeenLastCalledWith(CENTER, { queuedRounds: 1 });
    // A failing round after 39 s: 4 s instead of 5.
    h.afters.length = 0;
    expect(await round(undefined, new Error("boom"), 39_000)).toBe(43_000);
    expect(h.kickWorker).toHaveBeenLastCalledWith(CENTER, { failures: 1 });
  });

  it("never pauses less than 2 s: exactly 2 s still goes out, less is skipped for the nudge or the cron", async () => {
    expect(await round(undefined, batch({ more: true, backoff: true }), 41_000)).toBe(43_000);
    h.afters.length = 0;
    expect(await round(undefined, batch({ more: true, backoff: true }), 41_001)).toBeNull();
    h.afters.length = 0;
    expect(await round(undefined, batch({ more: true }), 42_000)).toBeNull();
  });

  it("with only results to wait for, wakes itself every 30 s, at most 20 rounds", async () => {
    expect(await round(undefined, batch({ more: true, onlyQueued: true }), 1_000)).toBe(31_000);
    expect(h.kickWorker).toHaveBeenLastCalledWith(CENTER, { queuedRounds: 1 });

    h.afters.length = 0;
    expect(await round({ centerId: CENTER, queuedRounds: 19 }, batch({ more: true, onlyQueued: true }), 1_000)).toBe(31_000);
    expect(h.kickWorker).toHaveBeenLastCalledWith(CENTER, { queuedRounds: 20 });

    h.afters.length = 0;
    expect(await round({ centerId: CENTER, queuedRounds: 20 }, batch({ more: true, onlyQueued: true }), 1_000)).toBeNull();
  });

  it("a batch that throws is logged and retried after 5 s, at most 3 failing rounds in a row", async () => {
    expect(await round(undefined, new Error("boom"), 1_000)).toBe(6_000);
    expect(h.kickWorker).toHaveBeenLastCalledWith(CENTER, { failures: 1 });
    expect(h.logServerError).toHaveBeenCalledTimes(1);

    h.afters.length = 0;
    expect(await round({ centerId: CENTER, failures: 1 }, new Error("boom"), 1_000)).toBe(6_000);
    expect(h.kickWorker).toHaveBeenLastCalledWith(CENTER, { failures: 2 });

    h.afters.length = 0;
    h.logServerError.mockClear();
    expect(await round({ centerId: CENTER, failures: 2 }, new Error("boom"), 1_000)).toBeNull();
    expect(h.logServerError).toHaveBeenCalledTimes(2);
    expect(String(h.logServerError.mock.calls[1][1])).toContain("stopped after 3 failing rounds");
  });

  it("ignores counters that aren't small whole numbers", async () => {
    expect(await round({ centerId: CENTER, failures: "2", queuedRounds: -4 }, new Error("boom"))).toBe(5_000);
    expect(h.kickWorker).toHaveBeenLastCalledWith(CENTER, { failures: 1 });
  });
});
