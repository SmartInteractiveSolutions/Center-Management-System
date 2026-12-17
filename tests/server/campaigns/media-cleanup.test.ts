import { asc, eq } from "drizzle-orm";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { campaignAttachments, campaignRecipients, campaigns, type CampaignStatus, type RecipientStatus } from "@/db/schema";
import { createFixture, type Fixture } from "../../helpers/fixtures";

const h = vi.hoisted(() => ({ logServerError: vi.fn() }));
vi.mock("server-only", () => ({}));
vi.mock("@/server/log", () => ({ logServerError: h.logServerError }));

import { purgeFinishedMedia, sweepCampaignMedia, type MediaStore } from "@/server/campaigns/media-cleanup";

const NOW = new Date("2026-12-16T03:00:00Z");
const HOUR = 60 * 60 * 1000;
const url = (name: string) => `https://store1.public.blob.vercel-storage.com/campaigns/${name}.jpg`;

let fx: Fixture;
beforeAll(async () => {
  fx = await createFixture();
});
beforeEach(async () => {
  vi.clearAllMocks();
  await fx.db.delete(campaigns);
});
afterEach(() => vi.unstubAllEnvs());

async function campaign(status: CampaignStatus, recipient: RecipientStatus, urls: string[], centerId = fx.miamiId) {
  const [c] = await fx.db
    .insert(campaigns)
    .values({ centerId, name: "x", message: "hi", status })
    .returning({ id: campaigns.id });
  await fx.db.insert(campaignRecipients).values({ campaignId: c.id, centerId, position: 0, mobile: "01000000001", status: recipient });
  await fx.db.insert(campaignAttachments).values(
    urls.map((u, position) => ({ campaignId: c.id, centerId, position, kind: "image" as const, url: u, mimetype: "image/jpeg", fileName: `p${position}.jpg` })),
  );
  return c.id;
}

const attachments = (id: string) =>
  fx.db
    .select({ url: campaignAttachments.url, fileName: campaignAttachments.fileName })
    .from(campaignAttachments)
    .where(eq(campaignAttachments.campaignId, id))
    .orderBy(asc(campaignAttachments.position));

/** A fake Blob store holding `files` (url → hours since upload). */
function fakeStore(files: Record<string, number> = {}) {
  const removed: string[] = [];
  const store: MediaStore = {
    remove: async (urls) => void removed.push(...urls),
    list: async () => Object.entries(files).map(([u, hours]) => ({ url: u, uploadedAt: new Date(NOW.getTime() - hours * HOUR) })),
  };
  return { store, removed };
}

describe("purgeFinishedMedia", () => {
  it("deletes a done campaign's files and keeps their names", async () => {
    const id = await campaign("done", "sent", [url("a"), url("b")]);
    const { store, removed } = fakeStore();
    expect(await purgeFinishedMedia(fx.db, fx.miamiId, store)).toBe(2);
    expect(removed.sort()).toEqual([url("a"), url("b")]);
    expect(await attachments(id)).toEqual([
      { url: "", fileName: "p0.jpg" },
      { url: "", fileName: "p1.jpg" },
    ]);
    expect(await purgeFinishedMedia(fx.db, fx.miamiId, store)).toBe(0);
  });

  it.each(["draft", "sending", "paused"] as const)("keeps the files of a %s campaign", async (status) => {
    await campaign(status, "pending", [url("a")]);
    const { store, removed } = fakeStore();
    expect(await purgeFinishedMedia(fx.db, undefined, store)).toBe(0);
    expect(removed).toEqual([]);
  });

  it.each(["sending", "queued"] as const)("waits while a cancelled campaign has a %s number", async (status) => {
    const id = await campaign("cancelled", status, [url("a")]);
    const { store, removed } = fakeStore();
    expect(await purgeFinishedMedia(fx.db, undefined, store)).toBe(0);
    await fx.db.update(campaignRecipients).set({ status: "sent" }).where(eq(campaignRecipients.campaignId, id));
    expect(await purgeFinishedMedia(fx.db, undefined, store)).toBe(1);
    expect(removed).toEqual([url("a")]);
  });

  it("keeps a done campaign's files for 7 days while it has failed numbers, so they can be sent again", async () => {
    const id = await campaign("done", "failed", [url("a")]);
    const finished = (daysAgo: number) =>
      fx.db.update(campaigns).set({ finishedAt: new Date(NOW.getTime() - daysAgo * 24 * HOUR) }).where(eq(campaigns.id, id));
    const { store, removed } = fakeStore();
    await finished(6.9);
    expect(await purgeFinishedMedia(fx.db, undefined, store, NOW)).toBe(0);
    await finished(7.1);
    expect(await sweepCampaignMedia(fx.db, store, NOW)).toBe(1);
    expect(removed).toEqual([url("a")]);
  });

  it("keeps a cancelled campaign's files for a day after a message with no result: WhatsApp may still fetch them", async () => {
    const id = await campaign("cancelled", "failed", [url("a")]);
    const handed = (hoursAgo: number) =>
      fx.db
        .update(campaignRecipients)
        .set({ error: "no result from WhatsApp", queuedAt: new Date(NOW.getTime() - hoursAgo * HOUR) })
        .where(eq(campaignRecipients.campaignId, id));
    const { store, removed } = fakeStore();
    await handed(23);
    expect(await purgeFinishedMedia(fx.db, undefined, store, NOW)).toBe(0);
    await handed(25);
    expect(await purgeFinishedMedia(fx.db, undefined, store, NOW)).toBe(1);
    expect(removed).toEqual([url("a")]);
  });

  it("doesn't wait for a cancelled campaign's failed numbers: they can't be sent again", async () => {
    await campaign("cancelled", "failed", [url("a")]);
    expect(await purgeFinishedMedia(fx.db, undefined, fakeStore().store, NOW)).toBe(1);
  });

  it("holds the campaign while it deletes, so it can't be sent again without its files", async () => {
    const id = await campaign("done", "failed", [url("a")]);
    const { store } = fakeStore();
    const order: string[] = [];
    let resent: Promise<unknown> | undefined;
    store.remove = async () => {
      // What "send again" does first: it waits for the clean-up to end.
      resent = fx.db
        .transaction((tx) => tx.select().from(campaigns).where(eq(campaigns.id, id)).for("update"))
        .then(() => order.push("send again"));
      await new Promise((r) => setTimeout(r, 50));
      order.push("files deleted");
    };
    expect(await purgeFinishedMedia(fx.db, undefined, store, NOW)).toBe(1);
    await resent;
    expect(order).toEqual(["files deleted", "send again"]);
    expect((await attachments(id))[0].url).toBe("");
  });

  it("keeps a file another unfinished campaign still uses", async () => {
    await campaign("done", "sent", [url("shared"), url("own")]);
    await campaign("paused", "pending", [url("shared")], fx.seoufId);
    const { store, removed } = fakeStore();
    await purgeFinishedMedia(fx.db, undefined, store);
    expect(removed).toEqual([url("own")]);
  });

  it("never touches a file outside the campaigns folder", async () => {
    await campaign("done", "sent", ["https://store1.public.blob.vercel-storage.com/other/x.jpg"]);
    const { store, removed } = fakeStore();
    expect(await purgeFinishedMedia(fx.db, undefined, store)).toBe(0);
    expect(removed).toEqual([]);
  });

  it("only looks at the branch it is given", async () => {
    await campaign("done", "sent", [url("seouf")], fx.seoufId);
    const { store, removed } = fakeStore();
    await purgeFinishedMedia(fx.db, fx.miamiId, store);
    expect(removed).toEqual([]);
  });

  it("logs a failed delete, never throws, and keeps the link for the next try", async () => {
    const id = await campaign("done", "sent", [url("a")]);
    const { store } = fakeStore();
    store.remove = async () => Promise.reject(new Error("down"));
    expect(await purgeFinishedMedia(fx.db, undefined, store)).toBe(0);
    expect(h.logServerError).toHaveBeenCalledTimes(1);
    expect((await attachments(id))[0].url).toBe(url("a"));
  });

  it("does nothing when storage isn't set up", async () => {
    vi.stubEnv("BLOB_READ_WRITE_TOKEN", "");
    const id = await campaign("done", "sent", [url("a")]);
    expect(await purgeFinishedMedia(fx.db)).toBe(0);
    expect((await attachments(id))[0].url).toBe(url("a"));
  });
});

describe("sweepCampaignMedia", () => {
  it("also deletes day-old uploads no campaign uses, keeping fresh ones and unfinished campaigns'", async () => {
    await campaign("done", "sent", [url("finished")]);
    await campaign("draft", "pending", [url("draft")]);
    const { store, removed } = fakeStore({ [url("draft")]: 100, [url("leftover")]: 25, [url("fresh")]: 23 });
    expect(await sweepCampaignMedia(fx.db, store, NOW)).toBe(2);
    expect(removed).toEqual([url("finished"), url("leftover")]);
  });

  it("logs a failed listing and never throws", async () => {
    const { store } = fakeStore();
    store.list = async () => Promise.reject(new Error("down"));
    expect(await sweepCampaignMedia(fx.db, store, NOW)).toBe(0);
    expect(h.logServerError).toHaveBeenCalledTimes(1);
  });
});
