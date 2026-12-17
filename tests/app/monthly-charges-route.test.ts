import { beforeEach, describe, expect, it, vi } from "vitest";

// The real route runs; the service is replaced so it can be counted and made to fail.
const h = vi.hoisted(() => ({ runMonthlyCharges: vi.fn(), logServerError: vi.fn() }));

vi.mock("@/db/client", () => ({ db: { marker: "db" } }));
vi.mock("@/server/log", () => ({ logServerError: h.logServerError }));
vi.mock("@/server/payments/monthly", () => ({ runMonthlyCharges: h.runMonthlyCharges }));

import { GET, maxDuration } from "@/app/api/cron/monthly-charges/route";

const SECRET = "cron-secret-for-tests-0123456789";
const call = (auth?: string) =>
  GET(
    new Request("http://localhost/api/cron/monthly-charges", {
      headers: auth === undefined ? {} : { authorization: auth },
    }),
  );

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("CRON_SECRET", SECRET);
  h.runMonthlyCharges.mockResolvedValue({ created: 3 });
});

describe("GET /api/cron/monthly-charges", () => {
  it("creates the month's fees and answers 200 with the count, never cached", async () => {
    const res = await call(`Bearer ${SECRET}`);
    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    expect(await res.json()).toEqual({ created: 3 });
    expect(h.runMonthlyCharges).toHaveBeenCalledTimes(1);
    expect(h.runMonthlyCharges).toHaveBeenCalledWith({ marker: "db" });
  });

  it("may run for five minutes", () => {
    expect(maxDuration).toBe(300);
  });

  it("is a 404 without a bearer, and charges nothing", async () => {
    expect((await call()).status).toBe(404);
    expect(h.runMonthlyCharges).not.toHaveBeenCalled();
  });

  it("is a 404 with the wrong bearer, and charges nothing", async () => {
    expect((await call("Bearer wrong")).status).toBe(404);
    expect((await call(SECRET)).status).toBe(404);
    expect(h.runMonthlyCharges).not.toHaveBeenCalled();
  });

  it("is a 404 when no secret is configured", async () => {
    vi.stubEnv("CRON_SECRET", "");
    expect((await call("Bearer ")).status).toBe(404);
    expect(h.runMonthlyCharges).not.toHaveBeenCalled();
  });

  it("logs a failure and answers 500", async () => {
    h.runMonthlyCharges.mockRejectedValue(new Error("boom"));
    const res = await call(`Bearer ${SECRET}`);
    expect(res.status).toBe(500);
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    expect(await res.json()).toEqual({ created: null, error: "failed" });
    expect(h.logServerError).toHaveBeenCalledTimes(1);
  });
});
