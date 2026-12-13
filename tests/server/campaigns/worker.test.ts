import { and, eq } from "drizzle-orm";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { activityLog, campaignRecipients, campaigns, whatsappConnections, type CampaignStatus, type RecipientStatus } from "@/db/schema";
import { sealSecret } from "@/server/crypto/secret-box";
import {
  createHypersender,
  type Hypersender,
  type MediaKind,
  type QueuedResult,
  type SendResult,
} from "@/server/whatsapp/hypersender";
import { createFixture, type Fixture } from "../../helpers/fixtures";

vi.mock("server-only", () => ({}));

import { kickWorker, runWorkerBatch } from "@/server/campaigns/worker";

const INSTANCE = "9f1c2b3a-4d5e-4f60-8a7b-1c2d3e4f5a6b";
const TOKEN = "fake-token-worker-0001";
const SECRET = "cron-secret-for-tests-0123456789";
const T0 = Date.parse("2026-12-13T10:00:00Z");
const HOUR = 60 * 60 * 1000;

let fx: Fixture;

beforeAll(async () => {
  fx = await createFixture();
  for (const centerId of [fx.miamiId, fx.seoufId]) {
    await fx.db
      .insert(whatsappConnections)
      .values({ centerId, instanceId: INSTANCE, tokenCipher: sealSecret(TOKEN), perMinute: 100 });
  }
});

beforeEach(async () => {
  await fx.db.delete(campaigns);
  await fx.db.delete(activityLog).where(eq(activityLog.entity, "campaign"));
  await fx.db.update(whatsappConnections).set({ leaseUntil: null, perMinute: 100 });
});

/** A fake clock: `sleep` moves time on at once, then runs the test's hook. */
function clock(start = T0) {
  let t = start;
  const c = {
    onSleep: null as null | (() => unknown),
    now: () => new Date(t),
    sleep: async (ms: number) => {
      t += ms;
      await c.onSleep?.();
    },
    advance: (ms: number) => {
      t += ms;
    },
    get t() {
      return t;
    },
  };
  return c;
}
type Clock = ReturnType<typeof clock>;

type SendCall = {
  kind: "text" | MediaKind;
  chatId: string;
  text: string;
  media?: { url: string; mimetype: string; fileName: string };
  at: number;
};

/** A fake Hypersender: sends answer with the next scripted reply (default: queued), lookups from `results`. */
function fakeSender(
  c: Clock,
  opts: {
    perMinute?: number;
    replies?: (SendResult | Error)[];
    results?: Record<string, QueuedResult>;
    defaultResult?: QueuedResult;
    onSend?: (call: SendCall) => unknown;
  } = {},
) {
  const calls: SendCall[] = [];
  const lookups: string[] = [];
  const replies = [...(opts.replies ?? [])];
  let n = 0;
  const send = async (call: SendCall): Promise<SendResult> => {
    calls.push(call);
    await opts.onSend?.(call);
    const reply = replies.shift();
    if (reply instanceof Error) throw reply;
    return reply ?? { ok: true, queuedUuid: `q-${++n}` };
  };
  const client: Hypersender = {
    sendText: (chatId, text) => send({ kind: "text", chatId, text, at: c.t }),
    sendMedia: (kind, chatId, media, caption) => send({ kind, chatId, text: caption, media, at: c.t }),
    queuedResult: async (uuid) => {
      lookups.push(uuid);
      return opts.results?.[uuid] ?? opts.defaultResult ?? { state: "processing" };
    },
    checkConnection: async () => true,
  };
  return { sender: { client, perMinute: opts.perMinute ?? 100 }, calls, lookups };
}

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });

/** The real client over a fake `fetch` answering with the given replies in turn. */
function realSender(replies: (Response | Error)[], perMinute = 100) {
  const urls: string[] = [];
  const fn = (async (input: RequestInfo | URL) => {
    urls.push(String(input));
    const next = replies.shift();
    if (!next) throw new Error("fake fetch: no reply left");
    if (next instanceof Error) throw next;
    return next;
  }) as typeof fetch;
  return { sender: { client: createHypersender({ instanceId: INSTANCE, token: TOKEN, fetch: fn }), perMinute }, urls };
}

const mobile = (i: number) => `0101234${String(i).padStart(4, "0")}`;
const chat = (m: string) => `20${m.slice(1)}@c.us`;

type RecipientSeed = {
  mobile: string;
  name?: string | null;
  status?: RecipientStatus;
  queuedUuid?: string;
  sentAt?: Date;
};

async function makeCampaign(opts: {
  centerId?: string;
  status?: CampaignStatus;
  message?: string;
  media?: { url: string; kind: MediaKind; mimetype: string; name: string };
  startedAt?: Date;
  recipients: RecipientSeed[];
}): Promise<string> {
  const centerId = opts.centerId ?? fx.miamiId;
  const [c] = await fx.db
    .insert(campaigns)
    .values({
      centerId,
      name: "حملة",
      message: opts.message ?? "أهلاً {name}، عندنا عرض",
      mediaUrl: opts.media?.url ?? null,
      mediaKind: opts.media?.kind ?? null,
      mediaMimetype: opts.media?.mimetype ?? null,
      mediaName: opts.media?.name ?? null,
      status: opts.status ?? "sending",
      startedAt: opts.startedAt ?? new Date(T0 - HOUR),
    })
    .returning({ id: campaigns.id });
  if (opts.recipients.length) {
    await fx.db.insert(campaignRecipients).values(
      opts.recipients.map((r) => ({
        campaignId: c.id,
        centerId,
        mobile: r.mobile,
        name: r.name ?? null,
        status: r.status ?? "pending",
        queuedUuid: r.queuedUuid ?? null,
        sentAt: r.sentAt ?? null,
      })),
    );
  }
  return c.id;
}

const recipientsOf = (campaignId: string) =>
  fx.db.select().from(campaignRecipients).where(eq(campaignRecipients.campaignId, campaignId));

const recipient = async (campaignId: string, m: string) =>
  (
    await fx.db
      .select()
      .from(campaignRecipients)
      .where(and(eq(campaignRecipients.campaignId, campaignId), eq(campaignRecipients.mobile, m)))
  )[0];

const campaignRow = async (id: string) => (await fx.db.select().from(campaigns).where(eq(campaigns.id, id)))[0];

const leaseOf = async (centerId: string) =>
  (await fx.db.select().from(whatsappConnections).where(eq(whatsappConnections.centerId, centerId)))[0]?.leaseUntil;

const autoPauseLogs = () =>
  fx.db
    .select()
    .from(activityLog)
    .where(and(eq(activityLog.entity, "campaign"), eq(activityLog.action, "campaign.autoPause")));

const run = (c: Clock, sender: { client: Hypersender; perMinute: number } | null, centerId = fx.miamiId) =>
  runWorkerBatch(fx.db, centerId, { sender, now: c.now, sleep: c.sleep });

describe("runWorkerBatch: sending", () => {
  it("sends each pending number once, personalized, then resolves the results and finishes the campaign", async () => {
    const id = await makeCampaign({
      recipients: [
        { mobile: mobile(1), name: "منى" },
        { mobile: mobile(2), name: "Ali" },
        { mobile: mobile(3), name: null },
      ],
    });
    const c = clock();
    const f = fakeSender(c, { defaultResult: { state: "sent" } });

    expect(await run(c, f.sender)).toEqual({ sent: 3, more: true, leased: true });
    expect(f.calls).toHaveLength(3);
    expect(f.calls.every((call) => call.kind === "text")).toBe(true);
    const byChat = new Map(f.calls.map((call) => [call.chatId, call.text]));
    expect(byChat.get(chat(mobile(1)))).toBe("أهلاً منى، عندنا عرض");
    expect(byChat.get(chat(mobile(2)))).toBe("أهلاً Ali، عندنا عرض");
    expect(byChat.get(chat(mobile(3)))).toBe("أهلاً، عندنا عرض");

    const rows = await recipientsOf(id);
    expect(rows.every((r) => r.status === "queued" && r.attempts === 1 && r.queuedUuid && r.sentAt)).toBe(true);
    expect(new Set(rows.map((r) => r.queuedUuid)).size).toBe(3);
    expect((await campaignRow(id)).status).toBe("sending");

    // The next run resolves the results; nothing is sent again.
    c.advance(5_000);
    expect(await run(c, f.sender)).toEqual({ sent: 0, more: false, leased: true });
    expect(f.calls).toHaveLength(3);
    expect(f.lookups.sort()).toEqual(rows.map((r) => r.queuedUuid).sort());
    const after = await recipientsOf(id);
    expect(after.every((r) => r.status === "sent")).toBe(true);
    // sent_at stays the moment it was handed to WhatsApp.
    for (const r of after) expect(r.sentAt).toEqual(rows.find((x) => x.id === r.id)!.sentAt);
    const done = await campaignRow(id);
    expect(done.status).toBe("done");
    expect(done.finishedAt).toEqual(new Date(c.t));
    expect(await leaseOf(fx.miamiId)).toBeNull();
  });

  it("queued results resolve to sent and failed (with the message); processing stays queued", async () => {
    const id = await makeCampaign({
      recipients: [
        { mobile: mobile(1), status: "queued", queuedUuid: "a", sentAt: new Date(T0 - 60_000) },
        { mobile: mobile(2), status: "queued", queuedUuid: "b", sentAt: new Date(T0 - 60_000) },
        { mobile: mobile(3), status: "queued", queuedUuid: "c", sentAt: new Date(T0 - 60_000) },
      ],
    });
    const c = clock();
    const f = fakeSender(c, {
      results: { a: { state: "sent" }, b: { state: "failed", error: "Not on WhatsApp." }, c: { state: "processing" } },
    });
    expect(await run(c, f.sender)).toEqual({ sent: 0, more: true, leased: true });
    expect((await recipient(id, mobile(1))).status).toBe("sent");
    expect(await recipient(id, mobile(2))).toMatchObject({ status: "failed", error: "Not on WhatsApp." });
    expect((await recipient(id, mobile(3))).status).toBe("queued");
    expect((await campaignRow(id)).status).toBe("sending");
  });

  it("sends an attachment to the right endpoint with the personalized caption", async () => {
    await makeCampaign({
      message: "شوف العرض يا {name}",
      media: {
        url: "https://abc.public.blob.vercel-storage.com/campaigns/flyer.png",
        kind: "image",
        mimetype: "image/png",
        name: "flyer.png",
      },
      recipients: [{ mobile: mobile(1), name: "منى" }],
    });
    const c = clock();
    const r = realSender([json(201, { queued: true, queued_request_uuid: "q-img" })]);
    expect(await run(c, r.sender)).toMatchObject({ sent: 1 });
    expect(r.urls).toEqual([`https://app.hypersender.com/api/whatsapp/v2/${INSTANCE}/send-image`]);

    await fx.db.delete(campaigns);
    await makeCampaign({
      message: "الملف يا {name}",
      media: { url: "https://abc.public.blob.vercel-storage.com/campaigns/f.pdf", kind: "file", mimetype: "application/pdf", name: "f.pdf" },
      recipients: [{ mobile: mobile(2), name: "علي" }],
    });
    const f = fakeSender(c);
    c.advance(60_000);
    await run(c, f.sender);
    expect(f.calls).toEqual([
      {
        kind: "file",
        chatId: chat(mobile(2)),
        text: "الملف يا علي",
        media: { url: "https://abc.public.blob.vercel-storage.com/campaigns/f.pdf", mimetype: "application/pdf", fileName: "f.pdf" },
        at: expect.any(Number),
      },
    ]);
  });

  it("sends from the oldest sending campaign first, one campaign at a time", async () => {
    const newer = await makeCampaign({
      startedAt: new Date(T0 - HOUR),
      recipients: [{ mobile: mobile(11) }, { mobile: mobile(12) }],
    });
    const older = await makeCampaign({
      startedAt: new Date(T0 - 2 * HOUR),
      recipients: [{ mobile: mobile(21) }, { mobile: mobile(22) }],
    });
    const c = clock();
    const f = fakeSender(c);
    await run(c, f.sender);
    expect(f.calls.map((x) => x.chatId).slice(0, 2).sort()).toEqual([chat(mobile(21)), chat(mobile(22))]);
    expect(f.calls.map((x) => x.chatId).slice(2).sort()).toEqual([chat(mobile(11)), chat(mobile(12))]);
    expect((await recipientsOf(older)).every((r) => r.status === "queued")).toBe(true);
    expect((await recipientsOf(newer)).every((r) => r.status === "queued")).toBe(true);
  });

  it("leaves other branches' campaigns alone", async () => {
    const seouf = await makeCampaign({ centerId: fx.seoufId, recipients: [{ mobile: mobile(1) }, { mobile: mobile(2) }] });
    const miami = await makeCampaign({ recipients: [{ mobile: mobile(3) }] });
    const c = clock();
    const f = fakeSender(c);
    expect(await run(c, f.sender)).toMatchObject({ sent: 1 });
    expect(f.calls.map((x) => x.chatId)).toEqual([chat(mobile(3))]);
    expect((await recipientsOf(seouf)).every((r) => r.status === "pending" && r.attempts === 0)).toBe(true);
    expect((await recipient(miami, mobile(3))).status).toBe("queued");
    expect(await leaseOf(fx.seoufId)).toBeNull();
  });

  it("does nothing while another worker holds the branch's lease", async () => {
    await makeCampaign({ recipients: [{ mobile: mobile(1) }] });
    const held = new Date(T0 + 30_000);
    await fx.db.update(whatsappConnections).set({ leaseUntil: held }).where(eq(whatsappConnections.centerId, fx.miamiId));
    const c = clock();
    const f = fakeSender(c);
    expect(await run(c, f.sender)).toEqual({ sent: 0, more: true, leased: false });
    expect(f.calls).toHaveLength(0);
    expect(await leaseOf(fx.miamiId)).toEqual(held);

    // Once that lease has run out, the branch is taken again.
    c.advance(31_000);
    expect(await run(c, f.sender)).toMatchObject({ sent: 1, leased: true });
  });
});

describe("runWorkerBatch: two workers at once (Review Focus 2)", () => {
  it("the second gets no lease; every pending number is sent exactly once", async () => {
    const id = await makeCampaign({ recipients: [1, 2, 3, 4].map((i) => ({ mobile: mobile(i) })) });
    const c = clock();
    const f = fakeSender(c);
    const results = await Promise.all([run(c, f.sender), run(c, f.sender)]);
    expect(results.map((r) => r.leased).sort()).toEqual([false, true]);
    expect(results.reduce((n, r) => n + r.sent, 0)).toBe(4);
    expect(f.calls).toHaveLength(4);
    expect(new Set(f.calls.map((x) => x.chatId)).size).toBe(4);
    expect((await recipientsOf(id)).every((r) => r.status === "queued" && r.attempts === 1)).toBe(true);
    expect(await leaseOf(fx.miamiId)).toBeNull();
  });
});

describe("runWorkerBatch: pace", () => {
  it("at 10 a minute never sends more than 10 in any minute, across batches, and never closer than 6 s", async () => {
    await fx.db.update(whatsappConnections).set({ perMinute: 10 }).where(eq(whatsappConnections.centerId, fx.miamiId));
    const id = await makeCampaign({ recipients: Array.from({ length: 30 }, (_, i) => ({ mobile: mobile(i + 1) })) });
    const c = clock();
    const f = fakeSender(c, { perMinute: 10 });
    for (let i = 0; i < 40; i++) {
      const res = await run(c, f.sender);
      if ((await recipientsOf(id)).every((r) => r.status !== "pending")) break;
      expect(res.more).toBe(true);
      c.advance(5_000); // the route's pause before the next batch
    }
    expect(f.calls).toHaveLength(30);
    expect(new Set(f.calls.map((x) => x.chatId)).size).toBe(30);
    const times = f.calls.map((x) => x.at);
    for (const t of times) {
      expect(times.filter((s) => s > t - 60_000 && s <= t).length).toBeLessThanOrEqual(10);
    }
    for (let i = 1; i < times.length; i++) expect(times[i] - times[i - 1]).toBeGreaterThanOrEqual(6_000);
  });

  it("counts the branch's sends from other runs in the last minute", async () => {
    await fx.db.update(whatsappConnections).set({ perMinute: 2 }).where(eq(whatsappConnections.centerId, fx.miamiId));
    // Two handed to WhatsApp 50 and 45 seconds ago (by another run): the 30 s spacing has
    // passed, but the minute is full until the older one is a minute old.
    await makeCampaign({
      status: "done",
      recipients: [
        { mobile: mobile(1), status: "sent", sentAt: new Date(T0 - 50_000) },
        { mobile: mobile(2), status: "failed", sentAt: new Date(T0 - 45_000) },
      ],
    });
    await makeCampaign({ recipients: [{ mobile: mobile(3) }] });
    const c = clock();
    const f = fakeSender(c, { perMinute: 2 });
    await run(c, f.sender);
    expect(f.calls.map((x) => x.at)).toEqual([T0 + 10_000]);
  });
});

describe("runWorkerBatch: WhatsApp down or rate-limiting (Review Focus 3)", () => {
  const cases: [string, Response | Error][] = [
    ["a 429", json(429, { message: "Too Many Attempts." })],
    ["a 503", json(503, { message: "down" })],
    ["a thrown fetch", new TypeError("fetch failed")],
  ];
  for (const [label, reply] of cases) {
    it(`${label} leaves the number pending, fails nothing and ends the batch`, async () => {
      const id = await makeCampaign({ recipients: [{ mobile: mobile(1) }, { mobile: mobile(2) }] });
      const c = clock();
      const r = realSender([reply]);
      expect(await run(c, r.sender)).toEqual({ sent: 0, more: true, leased: true });
      expect(r.urls).toHaveLength(1);
      const rows = await recipientsOf(id);
      expect(rows.every((x) => x.status === "pending" && x.attempts === 0 && x.error === null)).toBe(true);
      expect((await campaignRow(id)).status).toBe("sending");
      expect(await leaseOf(fx.miamiId)).toBeNull();
    });
  }

  it("a 422 fails that number with the message and carries on", async () => {
    const message = "The number you want to send the message to is not on whatsapp.";
    const id = await makeCampaign({ recipients: [{ mobile: mobile(1) }, { mobile: mobile(2) }] });
    const c = clock();
    const f = fakeSender(c, { replies: [{ ok: false, retry: false, error: message }] });
    expect(await run(c, f.sender)).toMatchObject({ sent: 1 });
    const rows = await recipientsOf(id);
    const failed = rows.find((x) => x.mobile === f.calls[0].chatId.replace(/^20/, "0").replace("@c.us", ""))!;
    expect(failed).toMatchObject({ status: "failed", error: message, attempts: 1 });
    expect(rows.filter((x) => x.status === "queued")).toHaveLength(1);
  });

  it("releases the lease even when a send throws", async () => {
    const id = await makeCampaign({ recipients: [{ mobile: mobile(1) }] });
    const c = clock();
    const f = fakeSender(c, { replies: [new Error("client blew up")] });
    await expect(run(c, f.sender)).rejects.toThrow("client blew up");
    expect(await leaseOf(fx.miamiId)).toBeNull();
    expect((await recipient(id, mobile(1))).status).toBe("pending");
  });
});

describe("runWorkerBatch: pause and cancel (Review Focus 4)", () => {
  it("pausing between two sends stops the batch before the next send", async () => {
    const id = await makeCampaign({ recipients: [1, 2, 3].map((i) => ({ mobile: mobile(i) })) });
    const c = clock();
    const f = fakeSender(c, {
      onSend: async () => {
        await fx.db.update(campaigns).set({ status: "paused" }).where(eq(campaigns.id, id));
      },
    });
    expect(await run(c, f.sender)).toMatchObject({ sent: 1 });
    expect(f.calls).toHaveLength(1);
    const rows = await recipientsOf(id);
    expect(rows.filter((r) => r.status === "queued")).toHaveLength(1);
    expect(rows.filter((r) => r.status === "pending")).toHaveLength(2);
    expect((await campaignRow(id)).status).toBe("paused");
  });

  it("pausing during the wait for the next slot stops the batch too", async () => {
    const id = await makeCampaign({ recipients: [1, 2].map((i) => ({ mobile: mobile(i) })) });
    const c = clock();
    const f = fakeSender(c);
    c.onSleep = () => fx.db.update(campaigns).set({ status: "paused" }).where(eq(campaigns.id, id));
    await run(c, f.sender);
    expect(f.calls).toHaveLength(1);
  });

  it("a cancelled or paused campaign is never sent", async () => {
    const cancelled = await makeCampaign({ status: "cancelled", recipients: [{ mobile: mobile(1) }] });
    const paused = await makeCampaign({ status: "paused", recipients: [{ mobile: mobile(2) }] });
    const draft = await makeCampaign({ status: "draft", recipients: [{ mobile: mobile(3) }] });
    const c = clock();
    const f = fakeSender(c);
    expect(await run(c, f.sender)).toEqual({ sent: 0, more: false, leased: true });
    expect(f.calls).toHaveLength(0);
    for (const id of [cancelled, paused, draft]) {
      expect((await recipientsOf(id))[0].status).toBe("pending");
    }
    expect((await campaignRow(paused)).status).toBe("paused");
  });

  it("a cancel during a send keeps that number skipped, whether the send went out or failed", async () => {
    const cancelDuringSend = (id: string) => async () => {
      await fx.db.update(campaigns).set({ status: "cancelled" }).where(eq(campaigns.id, id));
      await fx.db
        .update(campaignRecipients)
        .set({ status: "skipped" })
        .where(and(eq(campaignRecipients.campaignId, id), eq(campaignRecipients.status, "pending")));
    };

    const sentId = await makeCampaign({ recipients: [1, 2].map((i) => ({ mobile: mobile(i) })) });
    const c = clock();
    const ok = fakeSender(c, { onSend: cancelDuringSend(sentId) });
    await run(c, ok.sender);
    expect(ok.calls).toHaveLength(1);
    const rows = await recipientsOf(sentId);
    expect(rows.every((r) => r.status === "skipped")).toBe(true);
    // The one that went out keeps its id and time (it counts toward the pace), not its status.
    const went = rows.find((r) => chat(r.mobile) === ok.calls[0].chatId)!;
    expect(went).toMatchObject({ status: "skipped", queuedUuid: "q-1", attempts: 1 });
    expect(went.sentAt).not.toBeNull();

    await fx.db.delete(campaigns);
    const failId = await makeCampaign({ recipients: [{ mobile: mobile(3) }] });
    c.advance(60_000);
    const refused = fakeSender(c, {
      onSend: cancelDuringSend(failId),
      replies: [{ ok: false, retry: false, error: "Not on WhatsApp." }],
    });
    await run(c, refused.sender);
    expect(await recipient(failId, mobile(3))).toMatchObject({ status: "skipped", error: null });
  });

  it("keeps resolving the queued numbers of cancelled and paused campaigns, without new sends", async () => {
    const cancelled = await makeCampaign({
      status: "cancelled",
      recipients: [
        { mobile: mobile(1), status: "queued", queuedUuid: "c-1", sentAt: new Date(T0 - 60_000) },
        { mobile: mobile(2), status: "skipped" },
      ],
    });
    const paused = await makeCampaign({
      status: "paused",
      recipients: [
        { mobile: mobile(3), status: "queued", queuedUuid: "p-1", sentAt: new Date(T0 - 60_000) },
        { mobile: mobile(4), status: "pending" },
      ],
    });
    const c = clock();
    const f = fakeSender(c, {
      results: { "c-1": { state: "sent" }, "p-1": { state: "failed", error: "Not on WhatsApp." } },
    });
    expect(await run(c, f.sender)).toEqual({ sent: 0, more: false, leased: true });
    expect(f.calls).toHaveLength(0);
    expect((await recipient(cancelled, mobile(1))).status).toBe("sent");
    expect((await recipient(cancelled, mobile(2))).status).toBe("skipped");
    expect(await recipient(paused, mobile(3))).toMatchObject({ status: "failed", error: "Not on WhatsApp." });
    expect((await recipient(paused, mobile(4))).status).toBe("pending");
    expect((await campaignRow(cancelled)).status).toBe("cancelled");
    expect((await campaignRow(paused)).status).toBe("paused");
  });

  it("a paused campaign with a number still queued counts as work", async () => {
    await makeCampaign({
      status: "paused",
      recipients: [{ mobile: mobile(1), status: "queued", queuedUuid: "p-1", sentAt: new Date(T0 - 60_000) }],
    });
    const c = clock();
    expect(await run(c, fakeSender(c).sender)).toEqual({ sent: 0, more: true, leased: true });
  });
});

describe("runWorkerBatch: queued lookups that find nothing", () => {
  it("a 404 lookup leaves the number queued; after 24 hours it fails with no result", async () => {
    const id = await makeCampaign({
      recipients: [{ mobile: mobile(1), status: "queued", queuedUuid: "q-404", sentAt: new Date(T0 - HOUR) }],
    });
    const c = clock();
    const first = realSender([json(404, { message: "Not found." })]);
    expect(await run(c, first.sender)).toEqual({ sent: 0, more: true, leased: true });
    expect(first.urls).toEqual([`https://app.hypersender.com/api/whatsapp/v2/${INSTANCE}/queued-requests/q-404`]);
    expect(await recipient(id, mobile(1))).toMatchObject({ status: "queued", error: null });

    c.advance(23 * HOUR + 1);
    const second = realSender([json(404, { message: "Not found." })]);
    await run(c, second.sender);
    expect(await recipient(id, mobile(1))).toMatchObject({ status: "failed", error: "no result from WhatsApp" });
    expect((await campaignRow(id)).status).toBe("done");
  });

  it("a request still processing after 24 hours fails too", async () => {
    const id = await makeCampaign({
      recipients: [{ mobile: mobile(1), status: "queued", queuedUuid: "q-slow", sentAt: new Date(T0 - 25 * HOUR) }],
    });
    const c = clock();
    await run(c, fakeSender(c).sender);
    expect(await recipient(id, mobile(1))).toMatchObject({ status: "failed", error: "no result from WhatsApp" });
  });
});

describe("runWorkerBatch: lost or refused connection", () => {
  it("a 401 on a send pauses every sending campaign of the branch, leaves the numbers and logs one row each", async () => {
    const a = await makeCampaign({ recipients: [{ mobile: mobile(1) }, { mobile: mobile(2) }] });
    const b = await makeCampaign({ startedAt: new Date(T0), recipients: [{ mobile: mobile(3) }] });
    const other = await makeCampaign({ centerId: fx.seoufId, recipients: [{ mobile: mobile(4) }] });
    const c = clock();
    const r = realSender([json(401, { message: `Unauthenticated ${TOKEN}` })]);
    expect(await run(c, r.sender)).toEqual({ sent: 0, more: false, leased: true });
    expect(r.urls).toHaveLength(1);
    for (const id of [a, b]) {
      expect((await campaignRow(id)).status).toBe("paused");
    }
    expect((await recipientsOf(a)).every((x) => x.status === "pending" && x.error === null)).toBe(true);
    expect((await campaignRow(other)).status).toBe("sending");
    const logs = await autoPauseLogs();
    expect(logs).toHaveLength(2);
    expect(logs.map((l) => l.entityId).sort()).toEqual([a, b].sort());
    for (const l of logs) {
      expect(l).toMatchObject({ centerId: fx.miamiId, userId: null, details: { reason: "whatsappAuth" } });
      expect(JSON.stringify(l)).not.toContain(TOKEN);
    }
    expect(await leaseOf(fx.miamiId)).toBeNull();
  });

  it("a 403 on a queued lookup pauses too and leaves the number queued", async () => {
    const id = await makeCampaign({
      recipients: [
        { mobile: mobile(1), status: "queued", queuedUuid: "q-1", sentAt: new Date(T0 - 60_000) },
        { mobile: mobile(2) },
      ],
    });
    const c = clock();
    const r = realSender([json(403, {})]);
    expect(await run(c, r.sender)).toEqual({ sent: 0, more: false, leased: true });
    expect(r.urls).toHaveLength(1);
    expect((await campaignRow(id)).status).toBe("paused");
    expect((await recipient(id, mobile(1))).status).toBe("queued");
    expect((await recipient(id, mobile(2))).status).toBe("pending");
    expect((await autoPauseLogs())[0]).toMatchObject({ entityId: id, details: { reason: "whatsappAuth" } });
  });

  it("no connection pauses the branch's sending campaigns as not connected", async () => {
    const id = await makeCampaign({ recipients: [{ mobile: mobile(1) }] });
    const c = clock();
    expect(await run(c, null)).toEqual({ sent: 0, more: false, leased: false });
    expect((await campaignRow(id)).status).toBe("paused");
    expect((await recipient(id, mobile(1))).status).toBe("pending");
    const logs = await autoPauseLogs();
    expect(logs).toHaveLength(1);
    expect(logs[0]).toMatchObject({ entityId: id, details: { reason: "whatsappNotConnected" } });
  });

  it("loads the branch's connection itself, and a deleted one reads as not connected", async () => {
    const id = await makeCampaign({ recipients: [{ mobile: mobile(1) }] });
    const [saved] = await fx.db.delete(whatsappConnections).where(eq(whatsappConnections.centerId, fx.miamiId)).returning();
    try {
      const c = clock();
      expect(await runWorkerBatch(fx.db, fx.miamiId, { now: c.now, sleep: c.sleep })).toEqual({
        sent: 0,
        more: false,
        leased: false,
      });
      expect((await campaignRow(id)).status).toBe("paused");
    } finally {
      await fx.db.insert(whatsappConnections).values(saved);
    }
  });
});

describe("kickWorker", () => {
  const calls: { url: string; init: RequestInit }[] = [];
  let reply: () => Promise<Response> = async () => json(200, { sent: 0, more: false });
  const fakeFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ url: String(input), init: init ?? {} });
    return reply();
  }) as typeof fetch;
  const kick = (centerId?: string) => kickWorker(centerId, { db: fx.db, fetch: fakeFetch });
  let errors: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    calls.length = 0;
    reply = async () => json(200, { sent: 0, more: false });
    vi.stubEnv("CRON_SECRET", SECRET);
    vi.stubEnv("SITE_URL", "https://saqr.example");
    errors = vi.spyOn(console, "error").mockImplementation(() => {});
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    errors.mockRestore();
  });

  it("makes no request when the branch has nothing to send", async () => {
    await makeCampaign({ status: "done", recipients: [{ mobile: mobile(1), status: "sent" }] });
    await makeCampaign({ status: "paused", recipients: [{ mobile: mobile(2) }] });
    await makeCampaign({ status: "draft", recipients: [{ mobile: mobile(3) }] });
    await makeCampaign({ status: "sending", recipients: [{ mobile: mobile(4), status: "failed" }] });
    await kick(fx.miamiId);
    await kick();
    expect(calls).toHaveLength(0);
  });

  it("POSTs { centerId } to the worker route with the cron secret", async () => {
    await makeCampaign({ recipients: [{ mobile: mobile(1) }] });
    await kick(fx.miamiId);
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe("https://saqr.example/api/campaigns/worker");
    expect(calls[0].init.method).toBe("POST");
    expect((calls[0].init.headers as Record<string, string>).Authorization).toBe(`Bearer ${SECRET}`);
    expect(JSON.parse(String(calls[0].init.body))).toEqual({ centerId: fx.miamiId });
    expect(calls[0].init.signal).toBeInstanceOf(AbortSignal);
    await kick(fx.seoufId);
    expect(calls).toHaveLength(1);
  });

  it("without a branch, wakes every branch with work once", async () => {
    await makeCampaign({ recipients: [{ mobile: mobile(1) }, { mobile: mobile(2) }] });
    await makeCampaign({ startedAt: new Date(T0), recipients: [{ mobile: mobile(3) }] });
    await makeCampaign({
      centerId: fx.seoufId,
      status: "cancelled",
      recipients: [{ mobile: mobile(4), status: "queued", queuedUuid: "x", sentAt: new Date(T0) }],
    });
    await kick();
    const bodies = calls.map((c) => JSON.parse(String(c.init.body)).centerId).sort();
    expect(bodies).toEqual([fx.miamiId, fx.seoufId].sort());
  });

  it("never throws: a failed request is logged without the secret; waiting out the timeout is fine", async () => {
    await makeCampaign({ recipients: [{ mobile: mobile(1) }] });
    reply = async () => {
      throw new TypeError("fetch failed");
    };
    await expect(kick(fx.miamiId)).resolves.toBeUndefined();
    expect(errors).toHaveBeenCalledTimes(1);
    expect(String(errors.mock.calls[0][0])).not.toContain(SECRET);

    reply = async () => json(500, {});
    await kick(fx.miamiId);
    expect(errors).toHaveBeenCalledTimes(2);

    reply = async () => {
      throw new DOMException("The operation timed out.", "TimeoutError");
    };
    await kick(fx.miamiId);
    expect(errors).toHaveBeenCalledTimes(2);
  });

  it("without CRON_SECRET it logs and sends nothing", async () => {
    vi.stubEnv("CRON_SECRET", "");
    await makeCampaign({ recipients: [{ mobile: mobile(1) }] });
    await kick(fx.miamiId);
    expect(calls).toHaveLength(0);
    expect(errors).toHaveBeenCalledTimes(1);
  });

  it("ignores a branch id that is not a uuid", async () => {
    await kick("nope");
    expect(calls).toHaveLength(0);
    expect(errors).not.toHaveBeenCalled();
  });
});
