import { beforeEach, describe, expect, it, vi } from "vitest";
import { HookConflictError } from "workflow/errors";

// Outside the Workflow compiler "use workflow" / "use step" do nothing, so the real function
// runs here as plain code; only the runtime's own pieces (the hook, sleep, start) are replaced.
const h = vi.hoisted(() => ({
  log: [] as string[],
  slices: [] as unknown[],
  unsent: [] as (boolean | Error)[],
  work: [] as { centerId: string; connected: boolean }[],
  /** Called with each sleep's length; `"hang"` leaves it sleeping (something else must wake it). */
  onSleep: (() => undefined) as (ms: number) => "hang" | undefined,
  wakes: [] as unknown[],
  waiting: null as ((v: unknown) => void) | null,
  token: null as string | null,
  start: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("@/db/client", () => ({ db: { fake: "db" } }));
vi.mock("@/server/campaigns/send-slice", () => ({
  runSendSlice: async (_db: unknown, centerId: string) => {
    h.log.push(`slice ${centerId}`);
    const next = h.slices.shift();
    if (next === undefined) throw new Error("no slice scripted");
    if (typeof next === "function") return next();
    return next;
  },
}));
vi.mock("@/server/campaigns/worker", () => ({
  branchesWithWork: async () => {
    h.log.push("check work");
    return h.work;
  },
  hasUnsentWork: async () => {
    h.log.push("check");
    const next = h.unsent.shift() ?? false;
    if (next instanceof Error) throw next;
    return next;
  },
}));
vi.mock("workflow", () => ({
  createHook: ({ token }: { token: string }) => {
    h.token = token;
    return {
      then: (ok: (v: unknown) => unknown) =>
        new Promise((resolve) => {
          if (h.wakes.length > 0) resolve(h.wakes.shift());
          else h.waiting = resolve;
        }).then(ok),
      dispose: () => h.log.push("release"),
    };
  },
  sleep: (ms: number) => {
    h.log.push(`sleep ${ms / 1_000}`);
    return h.onSleep(ms) === "hang" ? new Promise(() => {}) : Promise.resolve();
  },
}));
vi.mock("workflow/api", () => ({ start: h.start }));

import { sendCampaigns, senderToken } from "@/workflows/send-campaigns";

const CENTER = "6f1c2b3a-4d5e-4f60-8a7b-1c2d3e4f5a6b";
const slice = (end: string, sent = 0) => ({ end, sent });
/** What `resumeHook` does: the payload goes to whoever waits, or is kept for the next one. */
const wake = () => {
  const w = h.waiting;
  h.waiting = null;
  if (w) w({});
  else h.wakes.push({});
};
const ENDED = ["release", "check"];

beforeEach(() => {
  h.log.length = 0;
  h.slices = [];
  h.unsent = [];
  h.work = [];
  h.wakes = [];
  h.waiting = null;
  h.token = null;
  h.onSleep = () => undefined;
  h.start.mockReset().mockResolvedValue({ runId: "wrun_next" });
});

describe("sendCampaigns", () => {
  it("sends slice after slice until nothing is left, however long it takes", async () => {
    h.slices = [...Array(50).fill(slice("more")), slice("done")];
    await sendCampaigns(CENTER);
    expect(h.log.filter((l) => l === `slice ${CENTER}`)).toHaveLength(51);
    expect(h.log.filter((l) => l === "sleep 4")).toHaveLength(50);
    expect(h.start).not.toHaveBeenCalled();
  });

  it("a long campaign is handed to a fresh run of the newest version after 60 slices, even with only results to wait for", async () => {
    for (const end of ["more", "waiting"]) {
      h.log.length = 0;
      h.start.mockClear();
      h.slices = Array(100).fill(slice(end));
      h.work = [{ centerId: CENTER, connected: true }];
      await sendCampaigns(CENTER);
      expect(h.log.filter((l) => l.startsWith("slice"))).toHaveLength(60);
      expect(h.log.slice(-2)).toEqual(["release", "check work"]);
      expect(h.start).toHaveBeenCalledExactlyOnceWith(sendCampaigns, [CENTER], {
        hook: { token: senderToken(CENTER) },
        deploymentId: "latest",
      });
    }
  });

  it("hands over nothing when the work is gone by then", async () => {
    h.slices = Array(60).fill(slice("more"));
    await sendCampaigns(CENTER);
    expect(h.start).not.toHaveBeenCalled();
  });

  it("listens on the branch's own token", async () => {
    h.slices = [slice("done")];
    await sendCampaigns(CENTER);
    expect(h.token).toBe(senderToken(CENTER));
    expect(senderToken(CENTER)).toContain(CENTER);
  });

  it("pauses by the rules: a backoff, then results, with the waits counted across slices", async () => {
    h.slices = [slice("backoff", 2), ...Array(30).fill(slice("waiting")), slice("done")];
    await sendCampaigns(CENTER);
    const sleeps = h.log.filter((l) => l.startsWith("sleep"));
    expect(sleeps).toEqual([...Array(30).fill("sleep 30"), "sleep 300"]);
  });

  it("a campaign started during a long wait is sent at once, and the waits start short again", async () => {
    h.slices = [...Array(43).fill(slice("waiting")), slice("waiting"), slice("done")];
    h.onSleep = (ms) => {
      if (ms !== 15 * 60_000) return undefined;
      queueMicrotask(wake);
      return "hang";
    };
    await sendCampaigns(CENTER);
    const sleeps = h.log.filter((l) => l.startsWith("sleep"));
    expect(sleeps.at(-2)).toBe("sleep 900");
    expect(sleeps.at(-1)).toBe("sleep 30");
  });

  it("a campaign started while a slice runs isn't missed: the pause after it ends at once", async () => {
    h.slices = [
      () => {
        wake();
        return slice("waiting");
      },
      slice("done"),
    ];
    h.onSleep = () => "hang";
    await sendCampaigns(CENTER);
    expect(h.log.filter((l) => l.startsWith("slice"))).toHaveLength(2);
  });

  it("wakes more than once", async () => {
    h.slices = [slice("waiting"), slice("waiting"), slice("waiting"), slice("done")];
    h.onSleep = () => {
      queueMicrotask(wake);
      return "hang";
    };
    await sendCampaigns(CENTER);
    expect(h.log.filter((l) => l.startsWith("slice"))).toHaveLength(4);
  });

  it("a wake-up ends one pause only: the next pause is waited out", async () => {
    h.slices = [slice("waiting"), slice("waiting"), slice("done")];
    let sleeps = 0;
    h.onSleep = () => {
      if (++sleeps === 1) queueMicrotask(wake);
      return "hang";
    };
    const run = sendCampaigns(CENTER);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(h.log.filter((l) => l.startsWith("slice"))).toHaveLength(2);
    wake();
    await run;
    expect(h.log.filter((l) => l.startsWith("slice"))).toHaveLength(3);
  });

  it("at the end frees the branch first, then looks once more", async () => {
    h.slices = [slice("done")];
    await sendCampaigns(CENTER);
    expect(h.log.slice(-2)).toEqual(ENDED);
    expect(h.start).not.toHaveBeenCalled();
  });

  it("a campaign started right at the end gets a new run, unless one took the branch already", async () => {
    h.slices = [slice("done")];
    h.unsent = [true];
    await sendCampaigns(CENTER);
    expect(h.start).toHaveBeenCalledExactlyOnceWith(sendCampaigns, [CENTER], {
      hook: { token: senderToken(CENTER) },
      deploymentId: "latest",
    });

    h.slices = [slice("done")];
    h.unsent = [true];
    h.start.mockRejectedValue(new HookConflictError(senderToken(CENTER), "wrun_other"));
    await expect(sendCampaigns(CENTER)).resolves.toBeUndefined();
  });

  it("an outage never ends the run: it keeps trying, with longer pauses, until the work is done", async () => {
    h.slices = [...Array(35).fill(slice("failed")), slice("more", 5), slice("done")];
    await sendCampaigns(CENTER);
    const sleeps = h.log.filter((l) => l.startsWith("sleep"));
    expect(sleeps.slice(0, 3)).toEqual(["sleep 5", "sleep 5", "sleep 30"]);
    expect(sleeps.slice(-2)).toEqual(["sleep 300", "sleep 4"]);
  });

  it("when the last look or the new run's start fails, tries again after 5 min instead of losing the campaign", async () => {
    h.slices = [slice("done")];
    h.unsent = [new Error("database down"), true, true];
    h.start.mockRejectedValueOnce(new Error("service down")).mockRejectedValueOnce(new Error("service down"));
    await sendCampaigns(CENTER);
    expect(h.log.slice(-6)).toEqual(["release", "check", "sleep 300", "check", "sleep 300", "check"]);
    expect(h.start).toHaveBeenCalledTimes(3);
  });

  it("when the newest version can't be reached, the fresh run starts on this one at once", async () => {
    h.slices = [slice("done")];
    h.unsent = [true];
    h.start.mockRejectedValueOnce(new Error("no newest version"));
    await sendCampaigns(CENTER);
    expect(h.start).toHaveBeenCalledTimes(2);
    expect(h.start).toHaveBeenLastCalledWith(sendCampaigns, [CENTER], { hook: { token: senderToken(CENTER) } });
    expect(h.log).not.toContain("sleep 300");
  });

  it("a step that was lost for good (its function died on every try) counts as a failure", async () => {
    const lost = () => {
      throw new Error("function died");
    };
    h.slices = [lost, slice("done")];
    await sendCampaigns(CENTER);
    expect(h.log.slice(0, 3)).toEqual([`slice ${CENTER}`, "sleep 5", `slice ${CENTER}`]);
  });
});
