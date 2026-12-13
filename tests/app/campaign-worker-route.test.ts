import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The real route runs; the batch, the wake-up and `after` are replaced.
const h = vi.hoisted(() => ({
  runWorkerBatch: vi.fn(),
  kickWorker: vi.fn(),
  logServerError: vi.fn(),
  afters: [] as (() => unknown)[],
}));

vi.mock("server-only", () => ({}));
vi.mock("@/db/client", () => ({ db: { fake: "db" } }));
vi.mock("@/server/log", () => ({ logServerError: h.logServerError }));
vi.mock("@/server/campaigns/worker", () => ({ runWorkerBatch: h.runWorkerBatch, kickWorker: h.kickWorker }));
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

beforeEach(() => {
  vi.clearAllMocks();
  h.afters.length = 0;
  vi.stubEnv("CRON_SECRET", SECRET);
  h.runWorkerBatch.mockResolvedValue({ sent: 3, more: false, leased: true });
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
    expect(h.runWorkerBatch).not.toHaveBeenCalled();
  });

  it("is a 401 when CRON_SECRET is not set", async () => {
    vi.stubEnv("CRON_SECRET", "");
    expect((await call(undefined, "Bearer ")).status).toBe(401);
    expect(h.runWorkerBatch).not.toHaveBeenCalled();
  });

  it("is a 400 without a branch id", async () => {
    expect((await call({})).status).toBe(400);
    expect((await call({ centerId: "nope" })).status).toBe(400);
    expect((await call("not json")).status).toBe(400);
    expect(h.runWorkerBatch).not.toHaveBeenCalled();
  });

  it("runs one batch for the branch and answers { sent, more }", async () => {
    const res = await call();
    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    expect(await res.json()).toEqual({ sent: 3, more: false });
    expect(h.runWorkerBatch).toHaveBeenCalledTimes(1);
    expect(h.runWorkerBatch).toHaveBeenCalledWith({ fake: "db" }, CENTER);
    expect(h.afters).toHaveLength(0);
  });

  it("with more work, wakes itself after the response and a 5 s pause", async () => {
    vi.useFakeTimers();
    h.runWorkerBatch.mockResolvedValue({ sent: 5, more: true, leased: true });
    expect(await (await call()).json()).toEqual({ sent: 5, more: true });
    expect(h.afters).toHaveLength(1);
    expect(h.kickWorker).not.toHaveBeenCalled();

    const done = Promise.resolve(h.afters[0]());
    await vi.advanceTimersByTimeAsync(4_999);
    expect(h.kickWorker).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    await done;
    expect(h.kickWorker).toHaveBeenCalledWith(CENTER);
  });

  it("a run that found the branch busy does not wake itself (the lease holder carries on)", async () => {
    h.runWorkerBatch.mockResolvedValue({ sent: 0, more: true, leased: false });
    expect(await (await call()).json()).toEqual({ sent: 0, more: true });
    expect(h.afters).toHaveLength(0);
  });

  it("a batch that throws answers 500 and is logged", async () => {
    h.runWorkerBatch.mockRejectedValue(new Error("boom"));
    const res = await call();
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: "failed" });
    expect(h.logServerError).toHaveBeenCalledTimes(1);
    expect(h.afters).toHaveLength(0);
  });
});
