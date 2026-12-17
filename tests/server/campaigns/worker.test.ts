import { and, asc, eq, sql } from "drizzle-orm";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  activityLog,
  campaignAttachments,
  campaignRecipients,
  campaignSends,
  campaigns,
  centers,
  whatsappConnections,
  type CampaignStatus,
  type RecipientStatus,
} from "@/db/schema";
import { sealSecret } from "@/server/crypto/secret-box";
import {
  createHypersender,
  type Hypersender,
  type ConnectionState,
  type MediaKind,
  type QueuedResult,
  type SendResult,
} from "@/server/whatsapp/hypersender";
import { createFixture, type Fixture } from "../../helpers/fixtures";

vi.mock("server-only", () => ({}));

import { branchesWithWork, hasUnsentWork, runWorkerBatch } from "@/server/campaigns/worker";

const INSTANCE = "9f1c2b3a-4d5e-4f60-8a7b-1c2d3e4f5a6b";
const TOKEN = "fake-token-worker-0001";
const T0 = Date.parse("2026-12-13T10:00:00Z");
const HOUR = 60 * 60 * 1000;
const INTERRUPTED = "sending was interrupted — check this number by hand";
const NO_RESULT = "no result from WhatsApp";

let fx: Fixture;

const connect = (centerId: string) =>
  fx.db
    .insert(whatsappConnections)
    .values({ centerId, instanceId: INSTANCE, tokenCipher: sealSecret(TOKEN), perMinute: 100 })
    .onConflictDoNothing();

beforeAll(async () => {
  fx = await createFixture();
});

beforeEach(async () => {
  await fx.db.delete(campaigns);
  await fx.db.delete(campaignSends);
  await fx.db.delete(activityLog).where(eq(activityLog.entity, "campaign"));
  await connect(fx.miamiId);
  await connect(fx.seoufId);
  await fx.db.update(whatsappConnections).set({ leaseUntil: null, perMinute: 100, tokenCipher: sealSecret(TOKEN) });
  await fx.db.update(centers).set({ deletedAt: null, purgeAfter: null });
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
  /** The text, or the attachment's caption (none after the first attachment). */
  text: string | undefined;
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
    /** What each check of the connection finds (the last one repeats; default: ok). */
    checks?: ConnectionState[];
  } = {},
) {
  const calls: SendCall[] = [];
  const lookups: string[] = [];
  const checks = [...(opts.checks ?? [])];
  const checkedAt: number[] = [];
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
    checkConnection: async () => {
      checkedAt.push(c.t);
      return (checks.length > 1 ? checks.shift() : checks[0]) ?? "ok";
    },
  };
  return { sender: { client, perMinute: opts.perMinute ?? 100 }, calls, lookups, checkedAt };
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
  queuedAt?: Date;
  lastCheckedAt?: Date;
  position?: number;
  partsSent?: number;
  error?: string;
};

type AttachmentSeed = { url: string; kind: MediaKind; mimetype: string; name: string };

async function makeCampaign(opts: {
  centerId?: string;
  status?: CampaignStatus;
  message?: string;
  media?: AttachmentSeed;
  attachments?: AttachmentSeed[];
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
      status: opts.status ?? "sending",
      startedAt: opts.startedAt ?? new Date(T0 - HOUR),
    })
    .returning({ id: campaigns.id });
  const attachments = opts.attachments ?? (opts.media ? [opts.media] : []);
  if (attachments.length) {
    await fx.db.insert(campaignAttachments).values(
      attachments.map((a, i) => ({
        campaignId: c.id,
        centerId,
        position: i,
        kind: a.kind,
        url: a.url,
        mimetype: a.mimetype,
        fileName: a.name,
      })),
    );
  }
  if (opts.recipients.length) {
    await fx.db.insert(campaignRecipients).values(
      opts.recipients.map((r, i) => ({
        campaignId: c.id,
        centerId,
        mobile: r.mobile,
        name: r.name ?? null,
        position: r.position ?? i,
        status: r.status ?? "pending",
        queuedUuid: r.queuedUuid ?? null,
        queuedAt: r.queuedAt ?? null,
        lastCheckedAt: r.lastCheckedAt ?? null,
        partsSent: r.partsSent ?? 0,
        error: r.error ?? null,
      })),
    );
  }
  return c.id;
}

const recipientsOf = (campaignId: string) =>
  fx.db
    .select()
    .from(campaignRecipients)
    .where(eq(campaignRecipients.campaignId, campaignId))
    .orderBy(asc(campaignRecipients.position));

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

const queuedAgo = (ms: number) => ({ status: "queued" as const, queuedAt: new Date(T0 - ms) });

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

    expect(await run(c, f.sender)).toEqual({ sent: 3, more: true, leased: true, backoff: false, onlyQueued: true });
    expect(f.calls.map((x) => [x.kind, x.chatId, x.text])).toEqual([
      ["text", chat(mobile(1)), "أهلاً منى، عندنا عرض"],
      ["text", chat(mobile(2)), "أهلاً Ali، عندنا عرض"],
      ["text", chat(mobile(3)), "أهلاً، عندنا عرض"],
    ]);
    const rows = await recipientsOf(id);
    for (const r of rows) {
      expect(r).toMatchObject({ status: "queued", attempts: 1, sentAt: null });
      expect(r.queuedUuid).toBeTruthy();
      expect(r.queuedAt).toBeInstanceOf(Date);
    }
    expect(new Set(rows.map((r) => r.queuedUuid)).size).toBe(3);
    const finishedAt = new Date(c.t);
    expect(await campaignRow(id)).toMatchObject({ status: "done", finishedAt }); // only results are left

    // The next run resolves the results; nothing is sent again.
    c.advance(30_000);
    expect(await run(c, f.sender)).toEqual({ sent: 0, more: false, leased: true, backoff: false, onlyQueued: false });
    expect(f.calls).toHaveLength(3);
    expect(f.lookups.sort()).toEqual(rows.map((r) => r.queuedUuid).sort());
    const after = await recipientsOf(id);
    for (const r of after) {
      expect(r.status).toBe("sent");
      // sent_at is when the result came back; queued_at stays the hand-off.
      expect(r.sentAt).toEqual(new Date(c.t));
      expect(r.queuedAt).toEqual(rows.find((x) => x.id === r.id)!.queuedAt);
    }
    expect(await campaignRow(id)).toMatchObject({ status: "done", finishedAt });
    expect(await leaseOf(fx.miamiId)).toBeNull();
  });

  it("sends to a number from another country at its own chat id (+966… → 966…@c.us)", async () => {
    const id = await makeCampaign({
      recipients: [
        { mobile: "+966501234567", name: "Sara" },
        { mobile: mobile(1), name: null },
      ],
    });
    const c = clock();
    const f = fakeSender(c);
    await run(c, f.sender);
    expect(f.calls.map((x) => [x.chatId, x.text])).toEqual([
      ["966501234567@c.us", "أهلاً Sara، عندنا عرض"],
      [chat(mobile(1)), "أهلاً، عندنا عرض"],
    ]);
    expect((await recipient(id, "+966501234567")).status).toBe("queued");
  });

  it("sends in upload order (position), not by number or id", async () => {
    const id = await makeCampaign({
      recipients: [
        { mobile: mobile(1), position: 2 },
        { mobile: mobile(2), position: 0 },
        { mobile: mobile(3), position: 1 },
      ],
    });
    const c = clock();
    const f = fakeSender(c);
    await run(c, f.sender);
    expect(f.calls.map((x) => x.chatId)).toEqual([chat(mobile(2)), chat(mobile(3)), chat(mobile(1))]);
    expect((await recipientsOf(id)).every((r) => r.status === "queued")).toBe(true);
  });

  it("queued results resolve to sent and failed (with the message); processing stays queued and is marked checked", async () => {
    const id = await makeCampaign({
      recipients: [
        { mobile: mobile(1), queuedUuid: "a", ...queuedAgo(60_000) },
        { mobile: mobile(2), queuedUuid: "b", ...queuedAgo(60_000) },
        { mobile: mobile(3), queuedUuid: "c", ...queuedAgo(60_000) },
      ],
    });
    const c = clock();
    const f = fakeSender(c, {
      results: { a: { state: "sent" }, b: { state: "failed", error: "Not on WhatsApp." }, c: { state: "processing" } },
    });
    expect(await run(c, f.sender)).toMatchObject({ sent: 0, more: true, onlyQueued: true });
    expect(await recipient(id, mobile(1))).toMatchObject({ status: "sent", sentAt: new Date(T0) });
    expect(await recipient(id, mobile(2))).toMatchObject({ status: "failed", error: "Not on WhatsApp." });
    expect(await recipient(id, mobile(3))).toMatchObject({ status: "queued", lastCheckedAt: new Date(T0) });
  });

  it("looks up those never checked first, the newest of them first but not one only just sent; then the least recently checked", async () => {
    await makeCampaign({
      recipients: [
        { mobile: mobile(1), queuedUuid: "checked-late", ...queuedAgo(10 * 60_000), lastCheckedAt: new Date(T0 - 2 * 60_000) },
        { mobile: mobile(2), queuedUuid: "checked-early", ...queuedAgo(9 * 60_000), lastCheckedAt: new Date(T0 - 3 * 60_000) },
        { mobile: mobile(3), queuedUuid: "never-old", ...queuedAgo(11 * 60_000) },
        { mobile: mobile(4), queuedUuid: "never-new", ...queuedAgo(60_000) },
        { mobile: mobile(5), queuedUuid: "just-sent", ...queuedAgo(5_000) },
      ],
    });
    const c = clock();
    const f = fakeSender(c);
    await run(c, f.sender);
    expect(f.lookups).toEqual(["never-new", "never-old", "checked-early"]);
    c.advance(60_000);
    await run(c, f.sender);
    expect(f.lookups.slice(3)).toEqual(["just-sent", "checked-late", "never-new"]);
  });

  it("asks for at most 3 results in any minute, across batches, and never for one twice in a minute", async () => {
    await makeCampaign({
      recipients: Array.from({ length: 10 }, (_, i) => ({ mobile: mobile(i + 1), queuedUuid: `r${i}`, ...queuedAgo(60_000) })),
    });
    const c = clock();
    const at: number[] = [];
    const f = fakeSender(c, { defaultResult: { state: "sent" } });
    const { queuedResult } = f.sender.client;
    f.sender.client.queuedResult = async (uuid) => {
      at.push(c.t);
      return queuedResult(uuid);
    };
    for (let i = 0; i < 12; i++) {
      await run(c, f.sender);
      c.advance(20_000);
    }
    expect(new Set(f.lookups).size).toBe(10);
    expect(f.lookups).toHaveLength(10);
    for (const t of at) expect(at.filter((x) => x > t - 60_000 && x <= t).length).toBeLessThanOrEqual(3);
  });

  it("doesn't ask again within a minute about the only number left", async () => {
    await makeCampaign({ recipients: [{ mobile: mobile(1), queuedUuid: "one", ...queuedAgo(60_000) }] });
    const c = clock();
    const f = fakeSender(c);
    await run(c, f.sender);
    c.advance(30_000);
    await run(c, f.sender);
    expect(f.lookups).toHaveLength(1);
    c.advance(31_000);
    await run(c, f.sender);
    expect(f.lookups).toHaveLength(2);
  });

  it("a rate-limited lookup stops the lookups, leaves the number unchecked, and sending goes on", async () => {
    const id = await makeCampaign({
      recipients: [
        { mobile: mobile(1), queuedUuid: "a", ...queuedAgo(60_000) },
        { mobile: mobile(2), queuedUuid: "b", ...queuedAgo(60_000) },
        { mobile: mobile(3) },
      ],
    });
    const c = clock();
    const f = fakeSender(c, { defaultResult: { state: "limited" } });
    expect(await run(c, f.sender)).toMatchObject({ sent: 1, backoff: false });
    expect(f.lookups).toHaveLength(1);
    expect(await recipient(id, mobile(1))).toMatchObject({ status: "queued", lastCheckedAt: null });
    expect(await recipient(id, mobile(2))).toMatchObject({ status: "queued", lastCheckedAt: null });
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
    await makeCampaign({ startedAt: new Date(T0 - HOUR), recipients: [{ mobile: mobile(11) }, { mobile: mobile(12) }] });
    await makeCampaign({ startedAt: new Date(T0 - 2 * HOUR), recipients: [{ mobile: mobile(21) }, { mobile: mobile(22) }] });
    const c = clock();
    const f = fakeSender(c);
    await run(c, f.sender);
    expect(f.calls.map((x) => x.chatId)).toEqual([mobile(21), mobile(22), mobile(11), mobile(12)].map(chat));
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
    expect(await run(c, f.sender)).toEqual({ sent: 0, more: true, leased: false, backoff: false, onlyQueued: false });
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
      expect(res).toMatchObject({ more: true, onlyQueued: false, backoff: false });
      c.advance(4_000); // the route's pause before the next batch
    }
    expect(f.calls).toHaveLength(30);
    expect(f.calls.map((x) => x.chatId)).toEqual(Array.from({ length: 30 }, (_, i) => chat(mobile(i + 1))));
    const times = f.calls.map((x) => x.at);
    for (const t of times) {
      expect(times.filter((s) => s > t - 60_000 && s <= t).length).toBeLessThanOrEqual(10);
    }
    for (let i = 1; i < times.length; i++) expect(times[i] - times[i - 1]).toBeGreaterThanOrEqual(6_000);
  });

  it("counts the branch's hand-offs from other runs in the last minute", async () => {
    await fx.db.update(whatsappConnections).set({ perMinute: 2 }).where(eq(whatsappConnections.centerId, fx.miamiId));
    // Two handed to WhatsApp 50 and 45 seconds ago (by another run): the 30 s spacing has
    // passed, but the minute is full until the older one is a minute old.
    await fx.db.insert(campaignSends).values([
      { centerId: fx.miamiId, sentAt: new Date(T0 - 50_000) },
      { centerId: fx.miamiId, sentAt: new Date(T0 - 45_000) },
      // Another branch's sends don't count.
      { centerId: fx.seoufId, sentAt: new Date(T0 - 5_000) },
    ]);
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
    [
      "a connection that never opened",
      new TypeError("fetch failed", { cause: Object.assign(new Error("refused"), { code: "ECONNREFUSED" }) }),
    ],
  ];
  for (const [label, reply] of cases) {
    it(`${label} puts the number back to pending, fails nothing and ends the batch with a backoff`, async () => {
      const id = await makeCampaign({ recipients: [{ mobile: mobile(1) }, { mobile: mobile(2) }] });
      const c = clock();
      const r = realSender([reply]);
      expect(await run(c, r.sender)).toEqual({ sent: 0, more: true, leased: true, backoff: true, onlyQueued: false });
      expect(r.urls).toHaveLength(1);
      const rows = await recipientsOf(id);
      for (const x of rows) expect(x).toMatchObject({ status: "pending", attempts: 0, error: null, queuedAt: null });
      expect((await campaignRow(id)).status).toBe("sending");
      expect(await leaseOf(fx.miamiId)).toBeNull();
    });
  }

  it("a 422 fails that number with the message and carries on", async () => {
    const message = "The number you want to send the message to is not on whatsapp.";
    const id = await makeCampaign({ recipients: [{ mobile: mobile(1) }, { mobile: mobile(2) }] });
    const c = clock();
    const f = fakeSender(c, { replies: [{ ok: false, retry: false, error: message }] });
    expect(await run(c, f.sender)).toMatchObject({ sent: 1, backoff: false });
    expect(await recipient(id, mobile(1))).toMatchObject({ status: "failed", error: message, attempts: 1 });
    expect((await recipient(id, mobile(2))).status).toBe("queued");
  });
});

describe("runWorkerBatch: WhatsApp's answer is lost (the message may have gone)", () => {
  const MIN = 60_000;
  const unsure: SendResult = { ok: false, retry: false, unsure: true, error: "timeout" };
  const LOST = "no clear answer from WhatsApp (timeout) — it may have arrived, check this number by hand";
  const many = (n: number) => Array.from({ length: n }, (_, i) => ({ mobile: mobile(i + 1) }));
  const statuses = async (id: string) => (await recipientsOf(id)).map((r) => r.status);

  const cases: [string, Response | Error][] = [
    ["a 503", json(503, { message: "down" })],
    ["a dropped connection", new TypeError("fetch failed", { cause: Object.assign(new Error("closed"), { code: "UND_ERR_SOCKET" }) })],
    ["a timeout", new DOMException("aborted", "AbortError")],
  ];
  for (const [label, reply] of cases) {
    it(`${label} fails that number for a person to check, ends the batch with a backoff, and never resends it`, async () => {
      const id = await makeCampaign({ recipients: many(2) });
      const c = clock();
      const r = realSender([reply]);
      expect(await run(c, r.sender)).toEqual({ sent: 0, more: true, leased: true, backoff: true, onlyQueued: false });
      expect(r.urls).toHaveLength(1);
      const [first, second] = await recipientsOf(id);
      expect(first).toMatchObject({ status: "failed", attempts: 1, partsSent: 0 });
      expect(first.error).toMatch(/^no clear answer from WhatsApp \(.+\) — it may have arrived, check this number by hand$/);
      expect(second).toMatchObject({ status: "pending", attempts: 0, error: null });
      expect((await campaignRow(id)).status).toBe("sending");
      expect(await leaseOf(fx.miamiId)).toBeNull();

      c.advance(MIN);
      const f = fakeSender(c);
      await run(c, f.sender);
      expect(f.calls.map((x) => x.chatId)).toEqual([chat(mobile(2))]);
    });
  }

  it("counts toward the pace: it may have gone out", async () => {
    await makeCampaign({ recipients: many(2) });
    const c = clock();
    await run(c, fakeSender(c, { perMinute: 1, replies: [unsure] }).sender);
    const f = fakeSender(c, { perMinute: 1 });
    c.advance(30_000);
    await run(c, f.sender);
    expect(f.calls.every((x) => x.at >= T0 + MIN)).toBe(true);
  });

  it("lost on the last number: the campaign finishes", async () => {
    const id = await makeCampaign({ recipients: many(1) });
    const c = clock();
    expect(await run(c, fakeSender(c, { replies: [unsure] }).sender)).toMatchObject({ more: false });
    expect((await campaignRow(id)).status).toBe("done");
    expect((await recipient(id, mobile(1))).error).toBe(LOST);
  });

  it("a cancel during that send still leaves the number failed, not skipped", async () => {
    const id = await makeCampaign({ recipients: many(1) });
    const c = clock();
    const f = fakeSender(c, {
      replies: [unsure],
      onSend: () => fx.db.update(campaigns).set({ status: "cancelled" }).where(eq(campaigns.id, id)),
    });
    await run(c, f.sender);
    expect(await recipient(id, mobile(1))).toMatchObject({ status: "failed", error: LOST });
  });

  it("looks before it sends again: while WhatsApp is down no more numbers are lost, then it carries on by itself", async () => {
    const id = await makeCampaign({ recipients: many(3) });
    const c = clock();
    await run(c, fakeSender(c, { replies: [unsure] }).sender);

    const down = fakeSender(c, { checks: ["down"] });
    for (let i = 0; i < 5; i++) {
      c.advance(5 * MIN);
      expect(await run(c, down.sender)).toEqual({ sent: 0, more: true, leased: true, backoff: true, onlyQueued: false });
    }
    expect(down.calls).toHaveLength(0);
    expect(down.checkedAt).toHaveLength(5);
    expect(await statuses(id)).toEqual(["failed", "pending", "pending"]);

    c.advance(MIN);
    const back = fakeSender(c);
    expect(await run(c, back.sender)).toMatchObject({ sent: 2, backoff: false });
    expect(back.checkedAt).toHaveLength(1);
    // Once one got through there is nothing to look for.
    await makeCampaign({ recipients: [{ mobile: mobile(9) }] });
    c.advance(MIN);
    const later = fakeSender(c);
    await run(c, later.sender);
    expect(later.checkedAt).toHaveLength(0);
  });

  it("a look that stays down for hours is not trusted for ever: one number is tried every 6 hours", async () => {
    const id = await makeCampaign({ recipients: many(10) });
    const c = clock();
    await run(c, fakeSender(c, { replies: [unsure] }).sender);
    const f = fakeSender(c, { checks: ["down"], replies: Array(9).fill(unsure) });
    // A whole night down, a batch every 15 minutes.
    for (let i = 0; i < 12 * 4; i++) {
      c.advance(15 * MIN);
      expect(await run(c, f.sender)).toMatchObject({ backoff: true, more: true });
    }
    expect(f.calls).toHaveLength(2);
    // Still sending, so it carries on by itself when WhatsApp is back.
    expect((await campaignRow(id)).status).toBe("sending");
    c.advance(15 * MIN);
    expect(await run(c, fakeSender(c).sender)).toMatchObject({ sent: 7 });
  });

  it("lookups that hang use up the batch: it backs off, rather than asking again at once", async () => {
    await makeCampaign({
      recipients: [
        ...Array.from({ length: 4 }, (_, i) => ({ mobile: mobile(i + 1), queuedUuid: `h${i}`, ...queuedAgo(MIN) })),
        { mobile: mobile(9) },
      ],
    });
    const c = clock();
    const f = fakeSender(c);
    const hang = (state: QueuedResult) => async () => {
      c.advance(10_000);
      return state;
    };
    const slow = (state: QueuedResult) => ({ ...f.sender, client: { ...f.sender.client, queuedResult: hang(state) } });
    expect(await run(c, slow({ state: "retry" }))).toMatchObject({ sent: 0, more: true, backoff: true });
    // Slow but answering is progress, not an outage.
    c.advance(MIN);
    expect(await run(c, slow({ state: "sent" }))).toMatchObject({ backoff: false });
  });

  it("a look that finds the token refused pauses the branch's campaigns, sending nothing", async () => {
    const id = await makeCampaign({ recipients: many(3) });
    const c = clock();
    await run(c, fakeSender(c, { replies: [unsure] }).sender);
    c.advance(MIN);
    const f = fakeSender(c, { checks: ["auth"] });
    expect(await run(c, f.sender)).toMatchObject({ more: false, leased: true });
    expect(f.calls).toHaveLength(0);
    expect(await campaignRow(id)).toMatchObject({ status: "paused", pausedReason: "whatsappAuth" });
  });

  it("doesn't look when nothing waits to be sent", async () => {
    await makeCampaign({
      recipients: [
        { mobile: mobile(1), queuedUuid: "a", ...queuedAgo(MIN) },
        { mobile: mobile(2), status: "failed", error: LOST, queuedAt: new Date(T0 - 1000) },
      ],
    });
    const c = clock();
    const f = fakeSender(c, { checks: ["down"] });
    expect(await run(c, f.sender)).toMatchObject({ backoff: false, onlyQueued: true });
    expect(f.checkedAt).toHaveLength(0);
  });

  it("5 in a row, across batches, pause the campaign; a message that got through starts the count again", async () => {
    const id = await makeCampaign({ recipients: many(12) });
    const c = clock();
    const lose = async () => {
      c.advance(MIN);
      await run(c, fakeSender(c, { replies: [unsure] }).sender);
    };
    for (let i = 0; i < 4; i++) await lose();
    expect((await campaignRow(id)).status).toBe("sending");
    // One gets through, then the next is lost.
    c.advance(MIN);
    await run(c, fakeSender(c, { replies: [{ ok: true, queuedUuid: "q-ok" }, unsure] }).sender);
    for (let i = 0; i < 3; i++) await lose();
    expect((await campaignRow(id)).status).toBe("sending");
    await lose();
    expect(await campaignRow(id)).toMatchObject({ status: "paused", pausedReason: "repeatedRefusals" });
    expect((await statuses(id)).filter((s) => s === "pending")).toHaveLength(2);
    expect(await autoPauseLogs()).toHaveLength(1);
  });
});

describe("runWorkerBatch: a send that dies midway", () => {
  it("releases the lease; the claimed number is failed as interrupted after 2 minutes and never resent", async () => {
    const id = await makeCampaign({ recipients: [{ mobile: mobile(1) }, { mobile: mobile(2) }] });
    const c = clock();
    const broken = fakeSender(c, { replies: [new Error("client blew up")] });
    await expect(run(c, broken.sender)).rejects.toThrow("client blew up");
    expect(await leaseOf(fx.miamiId)).toBeNull();
    expect((await recipient(id, mobile(1))).status).toBe("sending");

    // A minute later it is still mid-send: left alone, and the next number goes.
    c.advance(60_000);
    const f = fakeSender(c);
    await run(c, f.sender);
    expect(f.calls.map((x) => x.chatId)).toEqual([chat(mobile(2))]);
    expect((await recipient(id, mobile(1))).status).toBe("sending");
    expect((await campaignRow(id)).status).toBe("sending");

    c.advance(61_000);
    await run(c, f.sender);
    expect(await recipient(id, mobile(1))).toMatchObject({ status: "failed", error: INTERRUPTED });
    expect(f.calls.filter((x) => x.chatId === chat(mobile(1)))).toHaveLength(0);
  });

  it("a mid-send number keeps the campaign from finishing", async () => {
    const id = await makeCampaign({ recipients: [{ mobile: mobile(1), status: "sending", queuedAt: new Date(T0 - 10_000) }] });
    const c = clock();
    expect(await run(c, fakeSender(c).sender)).toMatchObject({ more: true, onlyQueued: true });
    expect((await campaignRow(id)).status).toBe("sending");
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
    expect(rows.map((r) => r.status)).toEqual(["queued", "pending", "pending"]);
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
    expect(await run(c, f.sender)).toEqual({ sent: 0, more: false, leased: true, backoff: false, onlyQueued: false });
    expect(f.calls).toHaveLength(0);
    for (const id of [cancelled, paused, draft]) {
      expect((await recipientsOf(id))[0].status).toBe("pending");
    }
    expect((await campaignRow(paused)).status).toBe("paused");
  });

  it("a cancel during a send skips the rest; the number being sent goes on to queued", async () => {
    const id = await makeCampaign({ recipients: [1, 2, 3].map((i) => ({ mobile: mobile(i) })) });
    const c = clock();
    const f = fakeSender(c, {
      onSend: async () => {
        // What cancelCampaign does: the campaign is cancelled, the waiting numbers skipped.
        await fx.db.update(campaigns).set({ status: "cancelled" }).where(eq(campaigns.id, id));
        await fx.db
          .update(campaignRecipients)
          .set({ status: "skipped" })
          .where(and(eq(campaignRecipients.campaignId, id), eq(campaignRecipients.status, "pending")));
      },
    });
    await run(c, f.sender);
    expect(f.calls).toHaveLength(1);
    expect((await recipientsOf(id)).map((r) => r.status)).toEqual(["queued", "skipped", "skipped"]);
  });

  it("a number moved off `sending` during its send is never overwritten (ok, refused, retry or unsure)", async () => {
    const skipDuringSend = (id: string) => async () => {
      await fx.db.update(campaignRecipients).set({ status: "skipped" }).where(eq(campaignRecipients.campaignId, id));
    };
    const replies: SendResult[] = [
      { ok: true, queuedUuid: "q-x" },
      { ok: false, retry: false, error: "Not on WhatsApp." },
      { ok: false, retry: true, error: "HTTP 429" },
      { ok: false, retry: false, unsure: true, error: "timeout" },
    ];
    const c = clock();
    for (const [i, reply] of replies.entries()) {
      await fx.db.delete(campaigns);
      const id = await makeCampaign({ recipients: [{ mobile: mobile(i + 1) }] });
      c.advance(60_000);
      const f = fakeSender(c, { onSend: skipDuringSend(id), replies: [reply] });
      await run(c, f.sender);
      expect(await recipient(id, mobile(i + 1))).toMatchObject({ status: "skipped", error: null, queuedUuid: null });
    }
  });

  it("keeps resolving the queued numbers of cancelled and paused campaigns, without new sends", async () => {
    const cancelled = await makeCampaign({
      status: "cancelled",
      recipients: [
        { mobile: mobile(1), queuedUuid: "c-1", ...queuedAgo(60_000) },
        { mobile: mobile(2), status: "skipped" },
      ],
    });
    const paused = await makeCampaign({
      status: "paused",
      recipients: [{ mobile: mobile(3), queuedUuid: "p-1", ...queuedAgo(60_000) }, { mobile: mobile(4) }],
    });
    const c = clock();
    const f = fakeSender(c, {
      results: { "c-1": { state: "sent" }, "p-1": { state: "failed", error: "Not on WhatsApp." } },
    });
    expect(await run(c, f.sender)).toEqual({ sent: 0, more: false, leased: true, backoff: false, onlyQueued: false });
    expect(f.calls).toHaveLength(0);
    expect((await recipient(cancelled, mobile(1))).status).toBe("sent");
    expect((await recipient(cancelled, mobile(2))).status).toBe("skipped");
    expect(await recipient(paused, mobile(3))).toMatchObject({ status: "failed", error: "Not on WhatsApp." });
    expect((await recipient(paused, mobile(4))).status).toBe("pending");
    expect((await campaignRow(cancelled)).status).toBe("cancelled");
    expect((await campaignRow(paused)).status).toBe("paused");
  });

  it("a paused campaign with a number still queued counts as work (only results to wait for)", async () => {
    await makeCampaign({ status: "paused", recipients: [{ mobile: mobile(1), queuedUuid: "p-1", ...queuedAgo(60_000) }] });
    const c = clock();
    expect(await run(c, fakeSender(c).sender)).toEqual({ sent: 0, more: true, leased: true, backoff: false, onlyQueued: true });
  });
});

describe("runWorkerBatch: nothing left to send", () => {
  it("finishes a campaign resumed after its last result came in, instead of leaving it sending for ever", async () => {
    const c = clock();
    const id = await makeCampaign({ recipients: [{ mobile: mobile(1), status: "sent" }, { mobile: mobile(2), status: "failed", error: "no" }] });
    expect(await branchesWithWork(fx.db, fx.miamiId)).toEqual([{ centerId: fx.miamiId, connected: true }]);
    const { sender, calls } = fakeSender(c);
    expect(await run(c, sender)).toMatchObject({ sent: 0, more: false });
    expect(calls).toEqual([]);
    expect((await campaignRow(id)).status).toBe("done");
    expect(await branchesWithWork(fx.db, fx.miamiId)).toEqual([]);
  });
});

describe("runWorkerBatch: once every message is handed over", () => {
  it("the campaign is done at once; its results still come in afterwards", async () => {
    const id = await makeCampaign({
      recipients: [
        { mobile: mobile(1), status: "sent", queuedAt: new Date(T0 - HOUR) },
        { mobile: mobile(2), queuedUuid: "slow", ...queuedAgo(60_000) },
      ],
    });
    const c = clock();
    expect(await run(c, fakeSender(c).sender)).toMatchObject({ more: true, onlyQueued: true });
    expect(await campaignRow(id)).toMatchObject({ status: "done", finishedAt: new Date(T0) });
    c.advance(2 * 60_000);
    const f = fakeSender(c, { results: { slow: { state: "sent" } } });
    expect(await run(c, f.sender)).toMatchObject({ more: false });
    expect(await recipient(id, mobile(2))).toMatchObject({ status: "sent" });
    expect(await campaignRow(id)).toMatchObject({ status: "done", finishedAt: new Date(T0) });
  });

  it("a number Hypersender keeps answering with an error is settled after 15 minutes, with its reason", async () => {
    const id = await makeCampaign({ recipients: [{ mobile: mobile(1), queuedUuid: "bad", ...queuedAgo(60_000) }] });
    const c = clock();
    const f = fakeSender(c, { defaultResult: { state: "retry", error: "Something went wrong" } });
    await run(c, f.sender);
    expect((await recipient(id, mobile(1))).status).toBe("queued");
    c.advance(14 * 60_000 + 1);
    expect(await run(c, f.sender)).toMatchObject({ more: false });
    expect(await recipient(id, mobile(1))).toMatchObject({ status: "failed", error: `${NO_RESULT} (Something went wrong)` });
  });

  it("a refused token still lets the last numbers settle, instead of leaving them in the queue", async () => {
    const id = await makeCampaign({ recipients: [{ mobile: mobile(1), queuedUuid: "a", ...queuedAgo(60_000) }] });
    const c = clock();
    const f = fakeSender(c, { defaultResult: { state: "auth" } });
    expect(await run(c, f.sender)).toMatchObject({ more: true, onlyQueued: true });
    c.advance(15 * 60_000);
    expect(await run(c, f.sender)).toMatchObject({ more: false });
    expect(await recipient(id, mobile(1))).toMatchObject({ status: "failed", error: NO_RESULT });
  });
});

describe("runWorkerBatch: Hypersender answers with its own errors", () => {
  const error: QueuedResult = { state: "retry", error: "Instance is offline" };
  const five = () =>
    Array.from({ length: 5 }, (_, i) => ({ mobile: mobile(i + 1), queuedUuid: `e${i}`, ...queuedAgo(2 * 60_000 + i) }));

  it("5 numbers in a row: the campaign pauses itself, rather than sending the rest into nothing", async () => {
    const id = await makeCampaign({ recipients: [...five(), ...Array.from({ length: 40 }, (_, i) => ({ mobile: mobile(i + 10) }))] });
    const c = clock();
    const f = fakeSender(c, { defaultResult: error, perMinute: 1 });
    await run(c, f.sender);
    expect((await campaignRow(id)).status).toBe("sending"); // 3 looked up so far
    c.advance(61_000);
    await run(c, f.sender);
    expect(await campaignRow(id)).toMatchObject({ status: "paused", pausedReason: "repeatedRefusals" });
  });

  it("after a resume the same 5 don't pause it again; 5 more do", async () => {
    const id = await makeCampaign({ recipients: [...five(), ...Array.from({ length: 40 }, (_, i) => ({ mobile: mobile(i + 10) }))] });
    const c = clock();
    const f = fakeSender(c, { defaultResult: error, perMinute: 1 });
    for (let i = 0; i < 2; i++) {
      await run(c, f.sender);
      c.advance(61_000);
    }
    expect((await campaignRow(id)).status).toBe("paused");
    await fx.db.update(campaigns).set({ status: "sending", pausedReason: null }).where(eq(campaigns.id, id));
    f.lookups.length = 0;
    await run(c, f.sender);
    expect(f.lookups.length).toBeGreaterThan(0);
    expect((await campaignRow(id)).status).toBe("sending");
    for (let i = 0; i < 12 && (await campaignRow(id)).status === "sending"; i++) {
      c.advance(61_000);
      await run(c, f.sender);
    }
    expect(await campaignRow(id)).toMatchObject({ status: "paused", pausedReason: "repeatedRefusals" });
  });

  it("a real answer in between breaks the row, even when the old errors are looked up again after it", async () => {
    const old = (i: number) => ({ mobile: mobile(i), queuedUuid: `old${i}`, ...queuedAgo(10 * 60_000 + i), error: "Instance is offline", lastCheckedAt: new Date(T0 - 5 * 60_000) });
    const id = await makeCampaign({
      recipients: [
        ...[1, 2, 3, 4].map(old),
        { mobile: mobile(5), status: "sent", queuedAt: new Date(T0 - 8 * 60_000), lastCheckedAt: new Date(T0 - 4 * 60_000) },
        { mobile: mobile(7) }, // still to send: WhatsApp keeps answering "too many" for it
      ],
    });
    const c = clock();
    const busy: SendResult = { ok: false, retry: true, error: "HTTP 429" };
    const f = fakeSender(c, { defaultResult: error, replies: [busy, busy] });
    await run(c, f.sender); // the old ones are looked up again: after the answer
    c.advance(61_000);
    // A new number handed over now comes back with an error too: 4 old + 1 new, but not in a row.
    await fx.db.insert(campaignRecipients).values({
      campaignId: id,
      centerId: fx.miamiId,
      position: 99,
      mobile: mobile(6),
      status: "queued",
      queuedUuid: "new",
      queuedAt: new Date(c.t - 2 * 60_000),
    });
    await run(c, f.sender);
    expect(f.lookups).toEqual(["old1", "old2", "old3", "new", "old4", "old1"]);
    expect((await campaignRow(id)).status).toBe("sending");
  });

  it("one that got through in between breaks the row", async () => {
    const id = await makeCampaign({ recipients: [...five(), ...Array.from({ length: 40 }, (_, i) => ({ mobile: mobile(i + 10) }))] });
    const c = clock();
    const f = fakeSender(c, { defaultResult: error, results: { e2: { state: "sent" } }, perMinute: 1 });
    await run(c, f.sender);
    c.advance(61_000);
    await run(c, f.sender);
    expect((await campaignRow(id)).status).toBe("sending");
  });
});

describe("runWorkerBatch: the database connection drops right after a send", () => {
  const lost = () => new Error("Connection terminated unexpectedly");
  /** `fx.db`, except that `transaction` and `update` go through the test's own hooks while they are set. */
  const hooked = (hooks: { transaction?: () => (typeof fx.db)["transaction"] | null; update?: () => (typeof fx.db)["update"] | null }) =>
    new Proxy(fx.db, {
      get(target, prop) {
        const hook = prop === "transaction" ? hooks.transaction?.() : prop === "update" ? hooks.update?.() : null;
        if (hook) return hook;
        const v = Reflect.get(target, prop, target);
        return typeof v === "function" ? v.bind(target) : v;
      },
    });

  it("a release whose answer was lost, tried again late, never undoes the claim of a batch that came after", async () => {
    const id = await makeCampaign({ recipients: [{ mobile: mobile(1) }] });
    const c = clock();
    let lose = true;
    let stolen = false;
    const db = hooked({
      transaction: () =>
        lose
          ? (async (fn: never) => {
              lose = false;
              await fx.db.transaction(fn);
              // Meanwhile the lease ran out and the next batch claimed the number again.
              c.onSleep = async () => {
                if (stolen) return;
                stolen = true;
                await fx.db
                  .update(campaignRecipients)
                  .set({ status: "sending", queuedAt: new Date(c.t + 1) })
                  .where(eq(campaignRecipients.campaignId, id));
              };
              throw lost();
            }) as never
          : null,
    });
    const f = fakeSender(c, { replies: [{ ok: false, retry: true, error: "HTTP 429" }] });
    await runWorkerBatch(db, fx.miamiId, { sender: f.sender, now: c.now, sleep: c.sleep });
    expect(stolen).toBe(true);
    expect((await recipient(id, mobile(1))).status).toBe("sending"); // still the other batch's
  });

  it("nothing went (rate-limited) and putting it back failed a few times: it still goes back in line", async () => {
    const id = await makeCampaign({ recipients: [{ mobile: mobile(1) }] });
    const c = clock();
    let fails = 5;
    const db = hooked({
      transaction: () =>
        fails > 0
          ? ((async () => {
              fails--;
              throw lost();
            }) as never)
          : null,
    });
    const f = fakeSender(c, { replies: [{ ok: false, retry: true, error: "HTTP 429" }] });
    // The batch still reports the database trouble; the number is back in line all the same.
    await expect(runWorkerBatch(db, fx.miamiId, { sender: f.sender, now: c.now, sleep: c.sleep })).rejects.toThrow("terminated");
    expect(await recipient(id, mobile(1))).toMatchObject({ status: "pending", partsSent: 0 });
  });

  it("a claim whose answer was lost while the campaign was cancelled: the number is skipped, as the cancel would have", async () => {
    const id = await makeCampaign({ recipients: [{ mobile: mobile(1) }] });
    const c = clock();
    let first = true;
    const db = hooked({
      update: () =>
        first
          ? (((table: typeof campaignRecipients) => ({
              set: (v: object) => ({
                where: (w: never) => ({
                  returning: (cols: never) => ({
                    catch: async (onLost: (e: unknown) => unknown) => {
                      first = false;
                      await fx.db.update(table).set(v).where(w).returning(cols);
                      await fx.db.update(campaigns).set({ status: "cancelled" }).where(eq(campaigns.id, id));
                      return onLost(lost());
                    },
                  }),
                }),
              }),
            })) as never)
          : null,
    });
    const f = fakeSender(c);
    await runWorkerBatch(db, fx.miamiId, { sender: f.sender, now: c.now, sleep: c.sleep }).catch(() => {});
    expect(f.calls).toHaveLength(0);
    expect(await recipient(id, mobile(1))).toMatchObject({ status: "skipped", queuedAt: null });
  });

  it("what was sent is still recorded, and everything goes exactly once", async () => {
    const id = await makeCampaign({ recipients: [{ mobile: mobile(1) }, { mobile: mobile(2) }] });
    const c = clock();
    let drops = 0;
    const f = fakeSender(c, { onSend: () => void (drops = 2) });
    const db = new Proxy(fx.db, {
      get(target, prop) {
        if (prop === "update" && drops > 0) {
          drops--;
          throw lost();
        }
        const v = Reflect.get(target, prop, target);
        return typeof v === "function" ? v.bind(target) : v;
      },
    });
    await runWorkerBatch(db, fx.miamiId, { sender: f.sender, now: c.now, sleep: c.sleep });
    expect((await recipientsOf(id)).map((r) => [r.status, r.partsSent])).toEqual([["queued", 1], ["queued", 1]]);
    expect(f.calls.map((x) => x.chatId)).toEqual([chat(mobile(1)), chat(mobile(2))]);
  });

  it("recorded but the answer lost: the number's next picture still goes", async () => {
    const pic = (n: number) => ({ url: `https://x/${n}.png`, kind: "image" as const, mimetype: "image/png", name: `${n}.png` });
    const id = await makeCampaign({ attachments: [pic(1), pic(2)], recipients: [{ mobile: mobile(1) }] });
    const c = clock();
    let drop = false;
    let first = true;
    const f = fakeSender(c, { onSend: () => void ((drop = first), (first = false)) });
    const db = new Proxy(fx.db, {
      get(target, prop) {
        if (prop === "update" && drop) {
          drop = false;
          return (table: typeof campaignRecipients) => ({
            set: (v: object) => ({
              where: (w: never) => ({
                returning: async (cols: never) => {
                  await target.update(table).set(v).where(w).returning(cols);
                  throw lost();
                },
              }),
            }),
          });
        }
        const v = Reflect.get(target, prop, target);
        return typeof v === "function" ? v.bind(target) : v;
      },
    });
    await runWorkerBatch(db, fx.miamiId, { sender: f.sender, now: c.now, sleep: c.sleep });
    expect(f.calls.map((x) => x.media?.fileName)).toEqual(["1.png", "2.png"]);
    expect(await recipient(id, mobile(1))).toMatchObject({ status: "queued", partsSent: 2 });
  });
});

describe("runWorkerBatch: queued lookups that find nothing", () => {
  it("a 404 lookup leaves the number queued; after 30 minutes it is given up with no result", async () => {
    const id = await makeCampaign({ recipients: [{ mobile: mobile(1), queuedUuid: "q-404", ...queuedAgo(10 * 60_000) }] });
    const c = clock();
    const first = realSender([json(404, { message: "Not found." })]);
    expect(await run(c, first.sender)).toMatchObject({ sent: 0, more: true, onlyQueued: true });
    expect(first.urls).toEqual([`https://app.hypersender.com/api/whatsapp/v2/${INSTANCE}/queued-requests/q-404`]);
    expect(await recipient(id, mobile(1))).toMatchObject({ status: "queued", error: null });

    c.advance(20 * 60_000 + 1);
    const second = realSender([json(404, { message: "Not found." })]);
    await run(c, second.sender);
    expect(await recipient(id, mobile(1))).toMatchObject({ status: "failed", error: NO_RESULT });
    expect((await campaignRow(id)).status).toBe("done");
  });

  it("past 30 minutes a number is given up without asking: the result is no longer kept", async () => {
    const id = await makeCampaign({ recipients: [{ mobile: mobile(1), queuedUuid: "q-slow", ...queuedAgo(31 * 60_000) }] });
    const c = clock();
    const f = fakeSender(c);
    await run(c, f.sender);
    expect(f.lookups).toEqual([]);
    expect(await recipient(id, mobile(1))).toMatchObject({ status: "failed", error: NO_RESULT });
    expect((await campaignRow(id)).status).toBe("done");
  });

  it("a request being processed again after an error loses that error's reason", async () => {
    const id = await makeCampaign({ recipients: [{ mobile: mobile(1), queuedUuid: "a", ...queuedAgo(60_000) }] });
    const c = clock();
    await run(c, fakeSender(c, { defaultResult: { state: "retry", error: "Instance is offline" } }).sender);
    c.advance(2 * 60_000);
    await run(c, fakeSender(c, { defaultResult: { state: "processing" } }).sender);
    expect(await recipient(id, mobile(1))).toMatchObject({ status: "queued", error: null });
  });

  it("an interrupted number counts its own campaign's messages, not every campaign's", async () => {
    const file = (n: number) => ({ url: `https://x/${n}.png`, kind: "image" as const, mimetype: "image/png", name: `${n}.png` });
    await makeCampaign({ attachments: [file(1), file(2), file(3)], recipients: [] });
    const id = await makeCampaign({
      attachments: [file(4), file(5)],
      recipients: [{ mobile: mobile(1), status: "sending", queuedAt: new Date(T0 - 5 * 60_000), partsSent: 1 }],
    });
    await run(clock(), null);
    expect((await recipient(id, mobile(1))).error).toContain("after 1 of 2 messages");
  });

  it("keeps the reason of a Hypersender error: shown if the number is given up, gone if it is sent after all", async () => {
    const id = await makeCampaign({
      recipients: [
        { mobile: mobile(1), queuedUuid: "a", ...queuedAgo(60_000) },
        { mobile: mobile(2), queuedUuid: "b", ...queuedAgo(60_000) },
      ],
    });
    const c = clock();
    await run(c, fakeSender(c, { defaultResult: { state: "retry", error: "Instance is offline" } }).sender);
    expect(await recipient(id, mobile(1))).toMatchObject({ status: "queued" });
    c.advance(2 * 60_000);
    await run(c, fakeSender(c, { results: { a: { state: "sent" } }, defaultResult: { state: "retry" } }).sender);
    expect(await recipient(id, mobile(1))).toMatchObject({ status: "sent", error: null });
    c.advance(30 * 60_000);
    await run(c, fakeSender(c).sender);
    expect(await recipient(id, mobile(2))).toMatchObject({ status: "failed", error: `${NO_RESULT} (Instance is offline)` });
  });
});

describe("runWorkerBatch: lost or refused connection", () => {
  it("a 401 on a send pauses every sending campaign of the branch, leaves the numbers and logs one row each", async () => {
    const a = await makeCampaign({ recipients: [{ mobile: mobile(1) }, { mobile: mobile(2) }] });
    const b = await makeCampaign({ startedAt: new Date(T0), recipients: [{ mobile: mobile(3) }] });
    const other = await makeCampaign({ centerId: fx.seoufId, recipients: [{ mobile: mobile(4) }] });
    const c = clock();
    const r = realSender([json(401, { message: `Unauthenticated ${TOKEN}` })]);
    expect(await run(c, r.sender)).toEqual({ sent: 0, more: false, leased: true, backoff: false, onlyQueued: false });
    expect(r.urls).toHaveLength(1);
    for (const id of [a, b]) expect(await campaignRow(id)).toMatchObject({ status: "paused", pausedReason: "whatsappAuth" });
    expect((await campaignRow(other)).pausedReason).toBeNull();
    for (const x of await recipientsOf(a)) expect(x).toMatchObject({ status: "pending", error: null, queuedAt: null });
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
      recipients: [{ mobile: mobile(1), queuedUuid: "q-1", ...queuedAgo(60_000) }, { mobile: mobile(2) }],
    });
    const c = clock();
    const r = realSender([json(403, {})]);
    expect(await run(c, r.sender)).toMatchObject({ sent: 0, more: true, onlyQueued: true, leased: true });
    expect(r.urls).toHaveLength(1);
    expect((await campaignRow(id)).status).toBe("paused");
    expect((await recipient(id, mobile(1))).status).toBe("queued");
    expect((await recipient(id, mobile(2))).status).toBe("pending");
    expect((await autoPauseLogs())[0]).toMatchObject({ entityId: id, details: { reason: "whatsappAuth" } });
  });

  it("no sender pauses the branch's sending campaigns as not connected", async () => {
    const id = await makeCampaign({ recipients: [{ mobile: mobile(1) }] });
    const c = clock();
    expect(await run(c, null)).toEqual({ sent: 0, more: false, leased: false, backoff: false, onlyQueued: false });
    expect(await campaignRow(id)).toMatchObject({ status: "paused", pausedReason: "notConnected" });
    expect((await recipient(id, mobile(1))).status).toBe("pending");
    const logs = await autoPauseLogs();
    expect(logs).toHaveLength(1);
    expect(logs[0]).toMatchObject({ entityId: id, details: { reason: "notConnected" } });
  });

  it("without a sender, still gives up an old queued number and an interrupted send", async () => {
    const id = await makeCampaign({
      status: "paused",
      recipients: [
        { mobile: mobile(1), queuedUuid: "old", ...queuedAgo(25 * HOUR) },
        { mobile: mobile(2), queuedUuid: "new", ...queuedAgo(10 * 60_000) },
        { mobile: mobile(3), status: "sending", queuedAt: new Date(T0 - 5 * 60_000) },
      ],
    });
    const c = clock();
    await run(c, null);
    expect(await recipient(id, mobile(1))).toMatchObject({ status: "failed", error: NO_RESULT });
    expect((await recipient(id, mobile(2))).status).toBe("queued");
    expect(await recipient(id, mobile(3))).toMatchObject({ status: "failed", error: INTERRUPTED });
  });

  it("loads the branch's connection itself, and a deleted one reads as not connected", async () => {
    const id = await makeCampaign({ recipients: [{ mobile: mobile(1) }] });
    await fx.db.delete(whatsappConnections).where(eq(whatsappConnections.centerId, fx.miamiId));
    const c = clock();
    expect(await runWorkerBatch(fx.db, fx.miamiId, { now: c.now, sleep: c.sleep })).toMatchObject({
      sent: 0,
      more: false,
      leased: false,
    });
    expect((await campaignRow(id)).status).toBe("paused");
  });
});

describe("runWorkerBatch: a token that can't be opened", () => {
  it("is logged without any secret and treated as refused: the branch's sending campaigns pause as whatsappAuth", async () => {
    const id = await makeCampaign({ recipients: [{ mobile: mobile(1) }, { mobile: mobile(2) }] });
    const sealed = sealSecret(TOKEN);
    // A sealed value whose body was changed: it fails authentication when opened.
    const broken = `${sealed.slice(0, -2)}${sealed.endsWith("AA") ? "BB" : "AA"}`;
    await fx.db.update(whatsappConnections).set({ tokenCipher: broken }).where(eq(whatsappConnections.centerId, fx.miamiId));
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const c = clock();
      expect(await runWorkerBatch(fx.db, fx.miamiId, { now: c.now, sleep: c.sleep })).toMatchObject({ sent: 0, more: false });
      expect(await campaignRow(id)).toMatchObject({ status: "paused", pausedReason: "whatsappAuth" });
      for (const r of await recipientsOf(id)) expect(r).toMatchObject({ status: "pending", attempts: 0, error: null });
      expect((await autoPauseLogs()).map((l) => l.details)).toEqual([{ reason: "whatsappAuth" }]);
      expect(errors).toHaveBeenCalled();
      const logged = errors.mock.calls.map((x) => x.map(String).join(" ")).join("\n");
      expect(logged).not.toContain(TOKEN);
      expect(logged).not.toContain(broken);
      expect(logged).not.toContain(broken.split(".")[3]);
      expect(await leaseOf(fx.miamiId)).toBeNull();
    } finally {
      errors.mockRestore();
    }
  });
});

describe("runWorkerBatch: repeated refusals", () => {
  const refused = (n: number): SendResult[] =>
    Array.from({ length: n }, () => ({ ok: false, retry: false, error: "Not on WhatsApp." }));

  it("5 refusals in a row pause the campaign as repeatedRefusals; those numbers stay failed, the rest wait", async () => {
    const id = await makeCampaign({ recipients: Array.from({ length: 7 }, (_, i) => ({ mobile: mobile(i + 1) })) });
    const other = await makeCampaign({ startedAt: new Date(T0), recipients: [{ mobile: mobile(21) }] });
    const c = clock();
    const f = fakeSender(c, { replies: refused(5) });
    expect(await run(c, f.sender)).toMatchObject({ sent: 1, leased: true });
    expect(await campaignRow(id)).toMatchObject({ status: "paused", pausedReason: "repeatedRefusals" });
    expect((await recipientsOf(id)).map((r) => r.status)).toEqual([
      "failed",
      "failed",
      "failed",
      "failed",
      "failed",
      "pending",
      "pending",
    ]);
    for (const r of (await recipientsOf(id)).slice(0, 5)) expect(r.error).toBe("Not on WhatsApp.");
    // Only that campaign: the branch's other sending campaign carries on.
    expect((await campaignRow(other)).status).toBe("done");
    expect((await recipient(other, mobile(21))).status).toBe("queued");
    const logs = await autoPauseLogs();
    expect(logs).toHaveLength(1);
    expect(logs[0]).toMatchObject({ entityId: id, userId: null, details: { reason: "repeatedRefusals" } });
  });

  it("after a resume the count starts again: 5 more refusals pause it, not the first", async () => {
    const id = await makeCampaign({ recipients: Array.from({ length: 12 }, (_, i) => ({ mobile: mobile(i + 1) })) });
    const c = clock();
    await run(c, fakeSender(c, { replies: refused(5) }).sender);
    expect((await campaignRow(id)).status).toBe("paused");
    await fx.db.update(campaigns).set({ status: "sending", pausedReason: null }).where(eq(campaigns.id, id));
    c.advance(60_000);
    const f = fakeSender(c, { replies: refused(7) });
    await run(c, f.sender);
    expect(f.calls).toHaveLength(5);
    expect(await campaignRow(id)).toMatchObject({ status: "paused", pausedReason: "repeatedRefusals" });
  });

  it("numbers WhatsApp took and failed later don't count", async () => {
    const id = await makeCampaign({
      recipients: [
        ...Array.from({ length: 4 }, (_, i) => ({
          mobile: mobile(i + 1),
          status: "failed" as const,
          partsSent: 1,
          queuedAt: new Date(T0 - HOUR + i * 1000),
        })),
        { mobile: mobile(8) },
        { mobile: mobile(9) },
      ],
    });
    const c = clock();
    await run(c, fakeSender(c, { replies: refused(1) }).sender);
    expect((await campaignRow(id)).status).not.toBe("paused");
    expect((await recipient(id, mobile(9))).status).toBe("queued");
  });

  it("a success in between starts the count again", async () => {
    const id = await makeCampaign({ recipients: Array.from({ length: 9 }, (_, i) => ({ mobile: mobile(i + 1) })) });
    const c = clock();
    const f = fakeSender(c, { replies: [...refused(4), { ok: true, queuedUuid: "q-ok" }, ...refused(4)] });
    expect(await run(c, f.sender)).toMatchObject({ sent: 1 });
    expect(f.calls).toHaveLength(9);
    expect(await campaignRow(id)).toMatchObject({ status: "done", pausedReason: null });
    expect(await autoPauseLogs()).toHaveLength(0);
  });

  it("a retry (429) between refusals neither counts nor resets: the batch just ends", async () => {
    const id = await makeCampaign({ recipients: Array.from({ length: 6 }, (_, i) => ({ mobile: mobile(i + 1) })) });
    const c = clock();
    const f = fakeSender(c, { replies: [...refused(4), { ok: false, retry: true, error: "HTTP 429" }] });
    expect(await run(c, f.sender)).toMatchObject({ backoff: true });
    expect((await campaignRow(id)).status).toBe("sending");
  });
});

describe("a deleted branch", () => {
  const softDelete = (centerId: string) =>
    fx.db
      .update(centers)
      .set({ deletedAt: new Date(), purgeAfter: new Date(Date.now() + 7 * 24 * HOUR) })
      .where(eq(centers.id, centerId));

  it("runWorkerBatch does nothing for it: no lease, no sends, no lookups", async () => {
    const id = await makeCampaign({
      recipients: [{ mobile: mobile(1) }, { mobile: mobile(2), queuedUuid: "q-1", ...queuedAgo(60_000) }],
    });
    await softDelete(fx.miamiId);
    const c = clock();
    const f = fakeSender(c, { defaultResult: { state: "sent" } });
    expect(await run(c, f.sender)).toEqual({ sent: 0, more: false, leased: false, backoff: false, onlyQueued: false });
    expect(f.calls).toHaveLength(0);
    expect(f.lookups).toHaveLength(0);
    expect(await leaseOf(fx.miamiId)).toBeNull();
    expect((await recipient(id, mobile(1))).status).toBe("pending");
    expect((await recipient(id, mobile(2))).status).toBe("queued");
  });
});

describe("the pace query's index", () => {
  it("campaign_recipients has an index on (center_id, queued_at)", async () => {
    const res = await fx.db.execute(
      sql`select indexdef from pg_indexes where tablename = 'campaign_recipients' and indexname = 'campaign_recipients_center_queued_idx'`,
    );
    const rows = (res as unknown as { rows: { indexdef: string }[] }).rows;
    expect(rows).toHaveLength(1);
    expect(rows[0].indexdef).toContain("(center_id, queued_at)");
  });
});

describe("hasUnsentWork", () => {
  const check = () => hasUnsentWork(fx.db, fx.miamiId);

  it("is true only for numbers waiting in a sending campaign of a connected branch", async () => {
    expect(await check()).toBe(false);
    // Results still to come don't count: a run that stopped over them would start again for ever.
    await makeCampaign({ status: "paused", recipients: [{ mobile: mobile(1) }, { mobile: mobile(2), ...queuedAgo(0) }] });
    await makeCampaign({ status: "sending", recipients: [{ mobile: mobile(3), ...queuedAgo(0) }] });
    expect(await check()).toBe(false);
    await makeCampaign({ status: "sending", recipients: [{ mobile: mobile(4) }] });
    expect(await check()).toBe(true);
    expect(await hasUnsentWork(fx.db, fx.seoufId)).toBe(false);
    await fx.db.delete(whatsappConnections).where(eq(whatsappConnections.centerId, fx.miamiId));
    expect(await check()).toBe(false);
  });
});

describe("runWorkerBatch: several attachments", () => {
  const EXT = { image: ["png", "image/png"], video: ["mp4", "video/mp4"], file: ["pdf", "application/pdf"] } as const;
  const A = (n: number, kind: MediaKind = "image"): AttachmentSeed => ({
    url: `https://abc.public.blob.vercel-storage.com/campaigns/a${n}.${EXT[kind][0]}`,
    kind,
    mimetype: EXT[kind][1],
    name: `a${n}.${EXT[kind][0]}`,
  });
  const media = (a: AttachmentSeed) => ({ url: a.url, mimetype: a.mimetype, fileName: a.name });
  const parts = (calls: SendCall[]) => calls.map((x) => [x.kind, x.chatId, x.text, x.media?.fileName ?? null]);

  it("sends the first attachment with the message as its caption, then the others without, in order, to each number", async () => {
    const id = await makeCampaign({
      message: "أهلاً {name}",
      attachments: [A(1), A(2, "file"), A(3, "video")],
      recipients: [
        { mobile: mobile(1), name: "منى" },
        { mobile: mobile(2), name: null },
      ],
    });
    const c = clock();
    const f = fakeSender(c);
    expect(await run(c, f.sender)).toMatchObject({ sent: 6 });
    expect(parts(f.calls)).toEqual([
      ["image", chat(mobile(1)), "أهلاً منى", "a1.png"],
      ["file", chat(mobile(1)), undefined, "a2.pdf"],
      ["video", chat(mobile(1)), undefined, "a3.mp4"],
      ["image", chat(mobile(2)), "أهلاً", "a1.png"],
      ["file", chat(mobile(2)), undefined, "a2.pdf"],
      ["video", chat(mobile(2)), undefined, "a3.mp4"],
    ]);
    const rows = await recipientsOf(id);
    // The last part's id is kept for the result lookup.
    expect(rows.map((r) => [r.status, r.partsSent, r.queuedUuid, r.attempts])).toEqual([
      ["queued", 3, "q-3", 1],
      ["queued", 3, "q-6", 1],
    ]);
  });

  it("a first attachment that is a file still carries the caption (as with one attachment)", async () => {
    await makeCampaign({ message: "Hi {name}", attachments: [A(1, "file"), A(2)], recipients: [{ mobile: mobile(1), name: "Ali" }] });
    const c = clock();
    const f = fakeSender(c);
    await run(c, f.sender);
    expect(parts(f.calls)).toEqual([
      ["file", chat(mobile(1)), "Hi Ali", "a1.pdf"],
      ["image", chat(mobile(1)), undefined, "a2.png"],
    ]);
    expect(f.calls[0].media).toEqual(media(A(1, "file")));
  });

  it("a retry mid-way puts the number back to pending with the parts sent so far; the next claim resumes there", async () => {
    const id = await makeCampaign({ message: "Hi", attachments: [A(1), A(2), A(3)], recipients: [{ mobile: mobile(1) }] });
    const c = clock();
    const f = fakeSender(c, { replies: [{ ok: true, queuedUuid: "p1" }, { ok: false, retry: true, error: "Too Many Attempts." }] });
    expect(await run(c, f.sender)).toMatchObject({ sent: 1, backoff: true });
    expect(await recipient(id, mobile(1))).toMatchObject({ status: "pending", partsSent: 1, error: null, attempts: 0 });

    c.advance(60_000);
    const g = fakeSender(c);
    await run(c, g.sender);
    expect(parts(g.calls)).toEqual([
      ["image", chat(mobile(1)), undefined, "a2.png"],
      ["image", chat(mobile(1)), undefined, "a3.png"],
    ]);
    expect(await recipient(id, mobile(1))).toMatchObject({ status: "queued", partsSent: 3, attempts: 1 });
    // Every part went exactly once across both runs.
    expect([...f.calls, ...g.calls].filter((x) => x.media?.fileName === "a1.png")).toHaveLength(1);
  });

  it("a 401 mid-way pauses the campaign and keeps the parts sent; resuming sends only the rest", async () => {
    const id = await makeCampaign({ message: "Hi", attachments: [A(1), A(2)], recipients: [{ mobile: mobile(1) }] });
    const c = clock();
    const f = fakeSender(c, { replies: [{ ok: true, queuedUuid: "p1" }, { ok: false, retry: false, auth: true, error: "Unauthenticated." }] });
    await run(c, f.sender);
    expect((await campaignRow(id)).status).toBe("paused");
    expect(await recipient(id, mobile(1))).toMatchObject({ status: "pending", partsSent: 1 });
    await fx.db.update(campaigns).set({ status: "sending", pausedReason: null }).where(eq(campaigns.id, id));
    c.advance(60_000);
    const g = fakeSender(c);
    await run(c, g.sender);
    expect(parts(g.calls)).toEqual([["image", chat(mobile(1)), undefined, "a2.png"]]);
  });

  it("a refused second part fails the number, saying how far it got, and the next number goes on", async () => {
    const id = await makeCampaign({ message: "Hi", attachments: [A(1), A(2), A(3)], recipients: [{ mobile: mobile(1) }, { mobile: mobile(2) }] });
    const c = clock();
    const f = fakeSender(c, { replies: [{ ok: true, queuedUuid: "p1" }, { ok: false, retry: false, error: "Media too large" }] });
    await run(c, f.sender);
    const failed = await recipient(id, mobile(1));
    expect(failed).toMatchObject({ status: "failed", partsSent: 1, attempts: 1 });
    expect(failed.error).toContain("Media too large");
    expect(failed.error).toContain("stopped after 1 of 3 messages");
    expect(f.calls.filter((x) => x.chatId === chat(mobile(1)))).toHaveLength(2);
    expect(await recipient(id, mobile(2))).toMatchObject({ status: "queued", partsSent: 3 });
  });

  it("an answer lost mid-way fails the number, saying how far it got; none of its parts goes again", async () => {
    const id = await makeCampaign({ message: "Hi", attachments: [A(1), A(2), A(3)], recipients: [{ mobile: mobile(1) }, { mobile: mobile(2) }] });
    const c = clock();
    const f = fakeSender(c, {
      replies: [{ ok: true, queuedUuid: "p1" }, { ok: false, retry: false, unsure: true, error: "HTTP 502" }],
    });
    expect(await run(c, f.sender)).toMatchObject({ sent: 1, backoff: true });
    expect(await recipient(id, mobile(1))).toMatchObject({
      status: "failed",
      partsSent: 1,
      attempts: 1,
      error: "no clear answer from WhatsApp (HTTP 502) after 1 of 3 messages — it may have arrived, check this number by hand",
    });
    c.advance(60_000);
    const g = fakeSender(c);
    await run(c, g.sender);
    expect(new Set(g.calls.map((x) => x.chatId))).toEqual(new Set([chat(mobile(2))]));
  });

  for (const [label, bad] of [
    ["refused", { ok: false, retry: false, error: "Media too large" }],
    ["lost", { ok: false, retry: false, unsure: true, error: "HTTP 500" }],
  ] as [string, SendResult][]) {
    it(`a later attachment ${label} for 5 numbers in a row pauses the campaign, though each got the first`, async () => {
      const id = await makeCampaign({
        message: "Hi",
        attachments: [A(1), A(2)],
        recipients: Array.from({ length: 8 }, (_, i) => ({ mobile: mobile(i + 1) })),
      });
      const c = clock();
      // The usual pace: a batch is too short for 5 numbers, so the count goes on across batches.
      const f = fakeSender(c, { perMinute: 10, replies: Array(8).fill([{ ok: true, queuedUuid: "p" }, bad]).flat() });
      for (let i = 0; i < 8; i++) {
        await run(c, f.sender);
        c.advance(60_000);
      }
      expect(f.calls).toHaveLength(10);
      expect(await campaignRow(id)).toMatchObject({ status: "paused", pausedReason: "repeatedRefusals" });
      expect((await recipientsOf(id)).filter((r) => r.status === "pending")).toHaveLength(3);
    });
  }

  it("a claim left mid-way is failed after 2 minutes and none of its parts is ever sent again", async () => {
    const id = await makeCampaign({
      message: "Hi",
      attachments: [A(1), A(2), A(3)],
      recipients: [{ mobile: mobile(1), status: "sending", partsSent: 1, queuedAt: new Date(T0 - 3 * 60_000) }],
    });
    const c = clock();
    const f = fakeSender(c);
    await run(c, f.sender);
    expect(await recipient(id, mobile(1))).toMatchObject({
      status: "failed",
      error: "sending was interrupted after 1 of 3 messages — check this number by hand",
      partsSent: 1,
    });
    expect(f.calls).toHaveLength(0);
  });

  describe("a cancel while a number is being sent (it skips only waiting numbers, not this one)", () => {
    const setStatus = (id: string, status: "cancelled" | "paused") =>
      fx.db.update(campaigns).set({ status }).where(eq(campaigns.id, id));

    it("a number put back after some of its messages went is failed, saying how far it got", async () => {
      const id = await makeCampaign({ message: "Hi", attachments: [A(1), A(2), A(3)], recipients: [{ mobile: mobile(1) }] });
      const c = clock();
      let cancelled = false;
      const f = fakeSender(c, {
        replies: [{ ok: true, queuedUuid: "p1" }, { ok: false, retry: true, error: "Too Many Attempts." }],
        onSend: async () => {
          if (!cancelled) await setStatus(id, "cancelled");
          cancelled = true;
        },
      });
      await run(c, f.sender);
      expect(await recipient(id, mobile(1))).toMatchObject({
        status: "failed",
        partsSent: 1,
        error: "cancelled after 1 of 3 messages",
      });
      c.advance(60_000);
      const g = fakeSender(c);
      await run(c, g.sender);
      expect(g.calls).toHaveLength(0);
    });

    it("a number put back before any of its messages went is skipped", async () => {
      const id = await makeCampaign({ message: "Hi", recipients: [{ mobile: mobile(1) }] });
      const c = clock();
      const f = fakeSender(c, {
        replies: [{ ok: false, retry: true, error: "Too Many Attempts." }],
        onSend: () => setStatus(id, "cancelled"),
      });
      await run(c, f.sender);
      expect(await recipient(id, mobile(1))).toMatchObject({ status: "skipped", partsSent: 0, error: null });
    });

    it("a pause instead keeps the number waiting, for the resume", async () => {
      const id = await makeCampaign({ message: "Hi", recipients: [{ mobile: mobile(1) }] });
      const c = clock();
      const f = fakeSender(c, {
        replies: [{ ok: false, retry: true, error: "Too Many Attempts." }],
        onSend: () => setStatus(id, "paused"),
      });
      await run(c, f.sender);
      expect(await recipient(id, mobile(1))).toMatchObject({ status: "pending", partsSent: 0, error: null });
    });
  });

  it("a claim lost during a part's send (failed by another run) stops there: no further part goes", async () => {
    const id = await makeCampaign({ message: "Hi", attachments: [A(1), A(2), A(3)], recipients: [{ mobile: mobile(1) }] });
    const c = clock();
    const f = fakeSender(c, {
      onSend: async () => {
        await fx.db.update(campaignRecipients).set({ status: "failed", error: INTERRUPTED }).where(eq(campaignRecipients.campaignId, id));
      },
    });
    await run(c, f.sender);
    expect(f.calls).toHaveLength(1);
    expect(await recipient(id, mobile(1))).toMatchObject({ status: "failed", error: INTERRUPTED });
  });

  it("the pace counts every message, attachments included: 2 a minute, 3 parts each", async () => {
    await fx.db.update(whatsappConnections).set({ perMinute: 2 }).where(eq(whatsappConnections.centerId, fx.miamiId));
    const id = await makeCampaign({ message: "Hi", attachments: [A(1), A(2), A(3)], recipients: [{ mobile: mobile(1) }, { mobile: mobile(2) }] });
    const c = clock();
    const f = fakeSender(c, { perMinute: 2 });
    for (let i = 0; i < 20; i++) {
      await run(c, f.sender);
      if ((await recipientsOf(id)).every((r) => r.status === "queued")) break;
      c.advance(4_000);
    }
    expect(f.calls).toHaveLength(6);
    const times = f.calls.map((x) => x.at);
    for (const t of times) expect(times.filter((s) => s > t - 60_000 && s <= t).length).toBeLessThanOrEqual(2);
    for (let i = 1; i < times.length; i++) expect(times[i] - times[i - 1]).toBeGreaterThanOrEqual(30_000);
    // One row per message in the send log.
    expect(await fx.db.select().from(campaignSends).where(eq(campaignSends.centerId, fx.miamiId))).toHaveLength(6);
    for (const r of await recipientsOf(id)) expect(r).toMatchObject({ status: "queued", partsSent: 3 });
  });
});
