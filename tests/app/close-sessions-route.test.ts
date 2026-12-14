import { beforeEach, describe, expect, it, vi } from "vitest";

// The real route runs; the service is replaced so it can be counted and made to fail.
const h = vi.hoisted(() => ({ closeStaleSessions: vi.fn(), logServerError: vi.fn() }));

vi.mock("@/db/client", () => ({ db: { marker: "db" } }));
vi.mock("@/server/log", () => ({ logServerError: h.logServerError }));
vi.mock("@/server/attendance/sessions", () => ({ closeStaleSessions: h.closeStaleSessions }));

import { GET } from "@/app/api/cron/close-sessions/route";

const SECRET = "cron-secret-for-tests-0123456789";
const call = (auth?: string) =>
  GET(
    new Request("http://localhost/api/cron/close-sessions", {
      headers: auth === undefined ? {} : { authorization: auth },
    }),
  );

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("CRON_SECRET", SECRET);
  h.closeStaleSessions.mockResolvedValue({ closed: 3 });
});

describe("GET /api/cron/close-sessions", () => {
  it("closes the stale sessions and answers 200 with the count, never cached", async () => {
    const res = await call(`Bearer ${SECRET}`);
    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    expect(await res.json()).toEqual({ closed: 3 });
    expect(h.closeStaleSessions).toHaveBeenCalledTimes(1);
    expect(h.closeStaleSessions).toHaveBeenCalledWith({ marker: "db" });
  });

  it("is a 404 without a bearer, and closes nothing", async () => {
    expect((await call()).status).toBe(404);
    expect(h.closeStaleSessions).not.toHaveBeenCalled();
  });

  it("is a 404 with the wrong bearer, and closes nothing", async () => {
    expect((await call("Bearer wrong")).status).toBe(404);
    expect((await call(SECRET)).status).toBe(404);
    expect(h.closeStaleSessions).not.toHaveBeenCalled();
  });

  it("is a 404 when no secret is configured", async () => {
    vi.stubEnv("CRON_SECRET", "");
    expect((await call("Bearer ")).status).toBe(404);
    expect(h.closeStaleSessions).not.toHaveBeenCalled();
  });

  it("logs a failure and answers 500", async () => {
    h.closeStaleSessions.mockRejectedValue(new Error("boom"));
    const res = await call(`Bearer ${SECRET}`);
    expect(res.status).toBe(500);
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    expect(await res.json()).toEqual({ closed: null, error: "failed" });
    expect(h.logServerError).toHaveBeenCalledTimes(1);
  });
});
