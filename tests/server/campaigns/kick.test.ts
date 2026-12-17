import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { eq, inArray } from "drizzle-orm";
import { HookConflictError, HookNotFoundError } from "workflow/errors";

const h = vi.hoisted(() => ({
  start: vi.fn(),
  resumeHook: vi.fn(),
  getHookByToken: vi.fn(),
  getRun: vi.fn(),
  cancel: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("@/db/client", () => ({ db: {} }));
vi.mock("workflow/api", () => ({
  start: h.start,
  resumeHook: h.resumeHook,
  getHookByToken: h.getHookByToken,
  getRun: h.getRun,
}));

import { activityLog, campaignRecipients, campaigns, centers, whatsappConnections } from "@/db/schema";
import { kickWorker } from "@/server/campaigns/kick";
import { sendCampaigns, senderToken } from "@/workflows/send-campaigns";
import { createFixture, type Fixture } from "../../helpers/fixtures";

const HOUR = 60 * 60_000;
let fx: Fixture;
let errors: ReturnType<typeof vi.spyOn>;

const deps = () => ({ db: fx.db });
const conflict = (centerId: string, owner = "wrun_owner") => new HookConflictError(senderToken(centerId), owner);
const started = () => h.start.mock.calls.map(([, [centerId]]) => centerId);

type Seed = { status: "pending" | "sending" | "queued" | "sent" | "failed"; queuedAt?: Date };
let n = 0;
async function makeCampaign(centerId: string, status: typeof campaigns.$inferInsert.status, recipients: Seed[]) {
  const [row] = await fx.db
    .insert(campaigns)
    .values({ centerId, name: `c${++n}`, message: "Hi", status, startedAt: new Date() })
    .returning({ id: campaigns.id });
  await fx.db.insert(campaignRecipients).values(
    recipients.map((r, i) => ({
      campaignId: row.id,
      centerId,
      position: i + 1,
      mobile: `010${String(++n).padStart(8, "0")}`,
      status: r.status,
      queuedAt: r.queuedAt,
      queuedUuid: r.status === "queued" ? `q-${n}` : null,
    })),
  );
  return row.id;
}

beforeAll(async () => {
  fx = await createFixture();
});

beforeEach(async () => {
  vi.resetAllMocks();
  h.start.mockResolvedValue({ runId: "wrun_new" });
  h.resumeHook.mockResolvedValue({ runId: "wrun_owner" });
  h.getHookByToken.mockRejectedValue(new HookNotFoundError("t"));
  h.getRun.mockReturnValue({ cancel: h.cancel });
  h.cancel.mockResolvedValue(undefined);
  errors = vi.spyOn(console, "error").mockImplementation(() => {});
  await fx.db.delete(campaigns);
  await fx.db.delete(activityLog);
  await fx.db.delete(whatsappConnections);
  for (const centerId of [fx.miamiId, fx.seoufId]) {
    await fx.db
      .insert(whatsappConnections)
      .values({ centerId, instanceId: "9f1c2b3a-4d5e-4f60-8a7b-1c2d3e4f5a6b", tokenCipher: "x", perMinute: 10 });
  }
});
afterEach(() => errors.mockRestore());

describe("kickWorker", () => {
  it("starts the branch's run, holding the branch's token", async () => {
    await makeCampaign(fx.miamiId, "sending", [{ status: "pending" }]);
    await kickWorker(fx.miamiId, "start", deps());
    expect(h.start).toHaveBeenCalledExactlyOnceWith(sendCampaigns, [fx.miamiId], {
      hook: { token: senderToken(fx.miamiId) },
    });
    expect(errors).not.toHaveBeenCalled();
  });

  it("starts nothing when the branch has nothing to send", async () => {
    await makeCampaign(fx.miamiId, "done", [{ status: "sent" }]);
    await makeCampaign(fx.miamiId, "paused", [{ status: "pending" }]);
    await makeCampaign(fx.miamiId, "draft", [{ status: "pending" }]);
    await makeCampaign(fx.miamiId, "cancelled", [{ status: "failed" }]);
    await kickWorker(fx.miamiId, "start", deps());
    await kickWorker(undefined, "replace", deps());
    expect(h.start).not.toHaveBeenCalled();
  });

  it("starts one for a sending campaign with nothing left to send: something has to finish it", async () => {
    await makeCampaign(fx.miamiId, "sending", [{ status: "failed" }]);
    await kickWorker(fx.miamiId, "nudge", deps());
    expect(h.start).toHaveBeenCalledTimes(1);
  });

  it("ignores a branch id that is not a uuid", async () => {
    await kickWorker("nope", "start", deps());
    expect(h.start).not.toHaveBeenCalled();
    expect(errors).not.toHaveBeenCalled();
  });

  it("without a branch, starts every connected branch with work once", async () => {
    await makeCampaign(fx.miamiId, "sending", [{ status: "pending" }, { status: "pending" }]);
    await makeCampaign(fx.miamiId, "sending", [{ status: "pending" }]);
    await makeCampaign(fx.seoufId, "cancelled", [{ status: "queued", queuedAt: new Date() }]);
    await kickWorker(undefined, "replace", deps());
    expect(started().sort()).toEqual([fx.miamiId, fx.seoufId].sort());
  });

  it("a branch with no connection starts nothing: its campaigns pause and stale numbers are given up here", async () => {
    await fx.db.delete(whatsappConnections).where(eq(whatsappConnections.centerId, fx.seoufId));
    const id = await makeCampaign(fx.seoufId, "sending", [
      { status: "pending" },
      { status: "queued", queuedAt: new Date(Date.now() - 25 * HOUR) },
    ]);
    await kickWorker(undefined, "replace", deps());
    expect(h.start).not.toHaveBeenCalled();
    const [row] = await fx.db.select().from(campaigns).where(eq(campaigns.id, id));
    expect(row).toMatchObject({ status: "paused", pausedReason: "notConnected" });
    const rows = await fx.db.select().from(campaignRecipients).where(eq(campaignRecipients.campaignId, id));
    expect(rows.map((r) => r.status).sort()).toEqual(["failed", "pending"]);
  });

  it("leaves a deleted branch alone, connected or not: no run, no pause", async () => {
    await makeCampaign(fx.miamiId, "sending", [{ status: "pending" }]);
    const seouf = await makeCampaign(fx.seoufId, "sending", [{ status: "pending" }]);
    await fx.db.delete(whatsappConnections).where(eq(whatsappConnections.centerId, fx.seoufId));
    const setDeleted = (deletedAt: Date | null) =>
      fx.db
        .update(centers)
        .set({ deletedAt, purgeAfter: deletedAt && new Date(deletedAt.getTime() + 7 * 24 * HOUR) })
        .where(inArray(centers.id, [fx.miamiId, fx.seoufId]));
    await setDeleted(new Date());
    try {
      await kickWorker(undefined, "replace", deps());
      await kickWorker(fx.miamiId, "start", deps());
      await kickWorker(fx.seoufId, "nudge", deps());
    } finally {
      await setDeleted(null);
    }
    expect(h.start).not.toHaveBeenCalled();
    const [row] = await fx.db.select().from(campaigns).where(eq(campaigns.id, seouf));
    expect(row).toMatchObject({ status: "sending", pausedReason: null });
  });

  describe("a campaign was started, and the branch already has a run", () => {
    beforeEach(() => makeCampaign(fx.miamiId, "sending", [{ status: "pending" }]));

    it("wakes that run instead of starting a second one", async () => {
      h.start.mockRejectedValue(conflict(fx.miamiId));
      await kickWorker(fx.miamiId, "start", deps());
      expect(h.start).toHaveBeenCalledTimes(1);
      expect(h.resumeHook).toHaveBeenCalledExactlyOnceWith(senderToken(fx.miamiId), {});
      expect(errors).not.toHaveBeenCalled();
    });

    it("starts a new one when that run ended in between", async () => {
      h.start.mockRejectedValueOnce(conflict(fx.miamiId));
      h.resumeHook.mockRejectedValueOnce(new HookNotFoundError("t"));
      await kickWorker(fx.miamiId, "start", deps());
      expect(h.start).toHaveBeenCalledTimes(2);
      expect(errors).not.toHaveBeenCalled();
    });

    it("gives up after 3 tries, and logs it", async () => {
      h.start.mockRejectedValue(conflict(fx.miamiId));
      h.resumeHook.mockRejectedValue(new HookNotFoundError("t"));
      await kickWorker(fx.miamiId, "start", deps());
      expect(h.start).toHaveBeenCalledTimes(3);
      expect(errors).toHaveBeenCalledTimes(1);
    });
  });

  describe("a newer version of the app went live since the branch's run started", () => {
    beforeEach(async () => {
      await makeCampaign(fx.miamiId, "sending", [{ status: "pending" }]);
      vi.stubEnv("VERCEL_DEPLOYMENT_ID", "dpl_new");
      vi.stubEnv("VERCEL_ENV", "production");
      h.start.mockRejectedValueOnce(conflict(fx.miamiId, "wrun_old"));
    });
    afterEach(() => vi.unstubAllEnvs());

    it("starting or resuming replaces the old run, so the new version sends", async () => {
      h.getHookByToken.mockResolvedValue({ runId: "wrun_old", resumeContext: { deploymentId: "dpl_old" } });
      await kickWorker(fx.miamiId, "start", deps());
      expect(h.getRun).toHaveBeenCalledExactlyOnceWith("wrun_old");
      expect(h.cancel).toHaveBeenCalledTimes(1);
      expect(h.start).toHaveBeenCalledTimes(2);
      expect(h.resumeHook).not.toHaveBeenCalled();
      expect(errors).not.toHaveBeenCalled();
    });

    it("only on the live site: a preview or an old address never replaces it", async () => {
      vi.stubEnv("VERCEL_ENV", "preview");
      h.getHookByToken.mockResolvedValue({ runId: "wrun_old", resumeContext: { deploymentId: "dpl_old" } });
      await kickWorker(fx.miamiId, "start", deps());
      expect(h.cancel).not.toHaveBeenCalled();
      expect(h.resumeHook).toHaveBeenCalledTimes(1);
    });

    it("when its version can't be read, the run is woken as before", async () => {
      h.getHookByToken.mockRejectedValue(new Error("service down"));
      await kickWorker(fx.miamiId, "start", deps());
      expect(h.cancel).not.toHaveBeenCalled();
      expect(h.resumeHook).toHaveBeenCalledTimes(1);
      expect(errors).not.toHaveBeenCalled();
    });

    it("a run of this same version is only woken; so is one that doesn't say", async () => {
      h.getHookByToken.mockResolvedValue({ runId: "wrun_old", resumeContext: { deploymentId: "dpl_new" } });
      await kickWorker(fx.miamiId, "start", deps());
      h.start.mockRejectedValueOnce(conflict(fx.miamiId, "wrun_old"));
      h.getHookByToken.mockResolvedValue({ runId: "wrun_old" });
      await kickWorker(fx.miamiId, "start", deps());
      expect(h.cancel).not.toHaveBeenCalled();
      expect(h.resumeHook).toHaveBeenCalledTimes(2);
    });
  });

  it("opening the page on a developer's computer sends nothing; pressing start there still does", async () => {
    await makeCampaign(fx.miamiId, "sending", [{ status: "pending" }]);
    vi.stubEnv("NODE_ENV", "development");
    try {
      await kickWorker(fx.miamiId, "nudge", deps());
      expect(h.start).not.toHaveBeenCalled();
      await kickWorker(fx.miamiId, "start", deps());
      expect(h.start).toHaveBeenCalledTimes(1);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  describe("the open page's nudge", () => {
    beforeEach(() => makeCampaign(fx.miamiId, "sending", [{ status: "pending" }]));

    it("does nothing while the branch has a run: it only looks, so it records no event", async () => {
      h.getHookByToken.mockResolvedValue({ runId: "wrun_owner" });
      h.getRun.mockReturnValue({ status: Promise.resolve("running") });
      await kickWorker(fx.miamiId, "nudge", deps());
      expect(h.getRun).toHaveBeenCalledWith("wrun_owner");
      expect(h.start).not.toHaveBeenCalled();
      expect(h.resumeHook).not.toHaveBeenCalled();
    });

    it("calls start for a run that never got going: the refused start sends its first message again", async () => {
      h.getHookByToken.mockResolvedValue({ runId: "wrun_owner" });
      h.getRun.mockReturnValue({ status: Promise.resolve("pending") });
      h.start.mockRejectedValue(conflict(fx.miamiId));
      await kickWorker(fx.miamiId, "nudge", deps());
      expect(h.start).toHaveBeenCalledTimes(1);
      expect(errors).not.toHaveBeenCalled();
    });

    it("starts one when the branch has none, and leaves one that came first alone", async () => {
      await kickWorker(fx.miamiId, "nudge", deps());
      expect(started()).toEqual([fx.miamiId]);
      h.start.mockRejectedValue(conflict(fx.miamiId));
      await kickWorker(fx.miamiId, "nudge", deps());
      expect(h.resumeHook).not.toHaveBeenCalled();
      expect(errors).not.toHaveBeenCalled();
    });
  });

  describe("the nightly sweep", () => {
    beforeEach(() => makeCampaign(fx.miamiId, "sending", [{ status: "pending" }]));

    it("ends the branch's run and starts a fresh one", async () => {
      h.start.mockRejectedValueOnce(conflict(fx.miamiId, "wrun_old"));
      await kickWorker(undefined, "replace", deps());
      expect(h.getRun).toHaveBeenCalledExactlyOnceWith("wrun_old");
      expect(h.cancel).toHaveBeenCalledTimes(1);
      expect(h.start).toHaveBeenCalledTimes(2);
      expect(h.resumeHook).not.toHaveBeenCalled();
      expect(errors).not.toHaveBeenCalled();
    });

    it("a run that ended by itself before it could be ended is no problem", async () => {
      h.start.mockRejectedValueOnce(conflict(fx.miamiId, "wrun_old"));
      h.cancel.mockRejectedValueOnce(new Error("run is already completed"));
      await kickWorker(undefined, "replace", deps());
      expect(h.start).toHaveBeenCalledTimes(2);
      expect(errors).not.toHaveBeenCalled();
    });

    it("one branch failing doesn't stop the others", async () => {
      await makeCampaign(fx.seoufId, "sending", [{ status: "pending" }]);
      h.start.mockImplementation(async (_fn: unknown, [centerId]: [string]) => {
        if (centerId === fx.miamiId) throw new Error("boom");
        return { runId: "wrun_new" };
      });
      await kickWorker(undefined, "replace", deps());
      expect(started()).toContain(fx.seoufId);
      expect(errors).toHaveBeenCalledTimes(1);
    });
  });

  it("never throws: a Workflow outage is logged", async () => {
    await makeCampaign(fx.miamiId, "sending", [{ status: "pending" }]);
    h.start.mockRejectedValue(new Error("service down"));
    await expect(kickWorker(fx.miamiId, "start", deps())).resolves.toBeUndefined();
    expect(errors).toHaveBeenCalledTimes(1);
  });
});
