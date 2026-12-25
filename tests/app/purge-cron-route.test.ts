import { beforeEach, describe, expect, it, vi } from "vitest";

// The real route runs; the two purge jobs are replaced so each can be made to fail.
const h = vi.hoisted(() => ({
  purgeDeletedBranches: vi.fn(),
  purgeTermCleanups: vi.fn(),
  logServerError: vi.fn(),
  dailySettle: vi.fn(),
  sweepCampaignMedia: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("@/db/client", () => ({ db: {} }));
vi.mock("@/server/log", () => ({ logServerError: h.logServerError }));
vi.mock("@/server/branches/deletion", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/server/branches/deletion")>()),
  purgeDeletedBranches: h.purgeDeletedBranches,
}));
vi.mock("@/server/students/term-cleanup", () => ({ purgeTermCleanups: h.purgeTermCleanups }));
vi.mock("@/server/campaigns/settle", () => ({ dailySettle: h.dailySettle }));

vi.mock("@/server/campaigns/media-cleanup", () => ({ sweepCampaignMedia: h.sweepCampaignMedia }));

import { GET } from "@/app/api/cron/purge-branches/route";

const SECRET = "cron-secret-for-tests-0123456789";
const call = (auth = `Bearer ${SECRET}`) =>
  GET(new Request("http://localhost/api/cron/purge-branches", { headers: { authorization: auth } }));

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("CRON_SECRET", SECRET);
  h.purgeDeletedBranches.mockResolvedValue({ purged: [{ id: "b1", name: "x" }] });
  h.purgeTermCleanups.mockResolvedValue({ purged: 2, failed: 0 });
  h.dailySettle.mockResolvedValue(undefined);
});

describe("GET /api/cron/purge-branches", () => {
  it("runs both purges and reports both counts", async () => {
    const res = await call();
    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    expect(await res.json()).toEqual({ purged: 1, termCleanups: 2, termCleanupsFailed: 0 });
  });

  it("still purges the clean-ups when the branch purge fails, and answers 500", async () => {
    h.purgeDeletedBranches.mockRejectedValue(new Error("boom"));
    const res = await call();
    expect(res.status).toBe(500);
    expect(h.purgeTermCleanups).toHaveBeenCalledTimes(1);
    expect(await res.json()).toEqual({ purged: null, termCleanups: 2, termCleanupsFailed: 0, error: "failed" });
    expect(h.logServerError).toHaveBeenCalledTimes(1);
  });

  it("still purges the branches when the clean-up purge fails, and answers 500", async () => {
    h.purgeTermCleanups.mockRejectedValue(new Error("boom"));
    const res = await call();
    expect(res.status).toBe(500);
    expect(h.purgeDeletedBranches).toHaveBeenCalledTimes(1);
    expect(await res.json()).toEqual({ purged: 1, termCleanups: null, termCleanupsFailed: 0, error: "failed" });
  });

  it("answers 500 when some clean-ups failed (the others were purged)", async () => {
    h.purgeTermCleanups.mockResolvedValue({ purged: 1, failed: 1 });
    const res = await call();
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ purged: 1, termCleanups: 1, termCleanupsFailed: 1, error: "failed" });
  });

  it("is a 404 without the secret, and runs nothing", async () => {
    expect((await call("Bearer wrong")).status).toBe(404);
    expect(h.purgeDeletedBranches).not.toHaveBeenCalled();
    expect(h.purgeTermCleanups).not.toHaveBeenCalled();
    expect(h.dailySettle).not.toHaveBeenCalled();
    expect(h.sweepCampaignMedia).not.toHaveBeenCalled();
  });

  it("closes silent campaign numbers after the purges", async () => {
    const order: string[] = [];
    h.purgeTermCleanups.mockImplementation(async () => {
      order.push("purge");
      return { purged: 0, failed: 0 };
    });
    h.dailySettle.mockImplementation(async () => {
      order.push("kick");
    });
    expect((await call()).status).toBe(200);
    expect(h.dailySettle).toHaveBeenCalledTimes(1);
    expect(h.dailySettle).toHaveBeenCalledWith({});
    expect(h.sweepCampaignMedia).toHaveBeenCalledTimes(1);
    expect(order).toEqual(["purge", "kick"]);
  });

  it("a failing worker wake-up is logged and never fails the job", async () => {
    h.dailySettle.mockRejectedValue(new Error("boom"));
    const res = await call();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ purged: 1, termCleanups: 2, termCleanupsFailed: 0 });
    expect(h.logServerError).toHaveBeenCalledTimes(1);
  });
});
