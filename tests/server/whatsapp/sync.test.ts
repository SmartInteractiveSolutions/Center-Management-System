import { and, eq } from "drizzle-orm";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  activityLog,
  campaignAttachments,
  campaignPhones,
  campaignRecipients,
  campaigns,
  phoneSends,
  whatsappPhones,
  whatsappSenders,
  whatsappTests,
} from "@/db/schema";
import { MISSING_FILE, NOT_ON_WHATSAPP, cancelledError, interruptedError, refusedError, unsureError } from "@/lib/campaigns/parts";
import type { Actor } from "@/server/actor";
import type { CenterScope } from "@/server/scope";
import { createFixture, makeActor, type Fixture } from "../../helpers/fixtures";
import { LINKED_AT, makePhone, makeSender } from "../../helpers/phones";
import { testScope } from "../../helpers/scope";

vi.mock("server-only", () => ({}));
import { cancelCampaign, pauseCampaign } from "@/server/campaigns/campaigns";
import { STALE_MS, dailySettle, settleStale } from "@/server/campaigns/settle";
import { relinkPhone } from "@/server/whatsapp/phones";
import { IDLE_MS, MAX_ATTEMPTS, REFUSALS_STOP, WORKING_MS, syncSender, type SyncAnswer, type SyncJob } from "@/server/whatsapp/sync";

let fx: Fixture;
let owner: Actor;
let miami: CenterScope;
let sender: string;
let phone: string;
/** 13 December 2026, noon in Cairo. */
const NOON = new Date("2026-12-13T10:00:00Z");
const later = (seconds: number, from = NOON) => new Date(from.getTime() + seconds * 1000);

beforeAll(async () => {
  fx = await createFixture();
  owner = await makeActor(fx, { role: "owner", username: "ownersync" });
  miami = await testScope(fx, fx.miamiId);
});
beforeEach(async () => {
  await fx.db.delete(campaigns);
  await fx.db.delete(whatsappTests);
  await fx.db.delete(whatsappPhones);
  await fx.db.delete(whatsappSenders);
  await fx.db.delete(activityLog);
  sender = await makeSender(fx);
  phone = await makePhone(fx, fx.miamiId, sender, { perMinute: 4 });
});

const report = (id = phone, over: Record<string, unknown> = {}) => ({
  id, link: LINKED_AT.toISOString(), state: "connected", mobile: null, qr: null, ready: true, ...over,
});
let turn = 0;
const sync = async (body: Record<string, unknown> = {}, now = NOON, who = sender): Promise<SyncAnswer> => {
  const answer = await syncSender(fx.db, who, { version: "1.1.0", turn: ++turn, phones: [report()], results: [], busy: [], ...body }, now);
  if (!answer || "stale" in answer) throw new Error("not taken in");
  return answer;
};
const result = (job: SyncJob, outcome: string, over: Record<string, unknown> = {}) => ({
  claim: job.claim, outcome, taken: outcome === "sent" ? job.parts.length : 0, error: null, ...over,
});
const num = (i: number) => `010${String(i).padStart(8, "0")}`;

async function campaign(numbers: number, over: Partial<typeof campaigns.$inferInsert> & { files?: number } = {}) {
  const { files = 0, ...rest } = over;
  const [c] = await fx.db
    .insert(campaigns)
    .values({ centerId: fx.miamiId, name: "x", message: "Hi {name}", status: "sending", startedAt: later(-60), ...rest })
    .returning();
  await fx.db.insert(campaignRecipients).values(
    Array.from({ length: numbers }, (_, i) => ({ campaignId: c.id, centerId: c.centerId, position: i, mobile: num(i), name: `n${i}` })),
  );
  if (files) {
    await fx.db.insert(campaignAttachments).values(
      Array.from({ length: files }, (_, position) => ({
        campaignId: c.id, centerId: c.centerId, position, kind: "image" as const, url: `https://x/${position}`, fileName: `${position}.png`, mimetype: "image/png",
      })),
    );
  }
  return c.id;
}
const numbers = (id: string) => fx.db.select().from(campaignRecipients).where(eq(campaignRecipients.campaignId, id)).orderBy(campaignRecipients.position);
const states = async (id: string) => (await numbers(id)).map((r) => r.status);
const campaignOf = async (id: string) => (await fx.db.select().from(campaigns).where(eq(campaigns.id, id)))[0];
const phoneRow = async (id = phone) => (await fx.db.select().from(whatsappPhones).where(eq(whatsappPhones.id, id)))[0];
const setPhone = (over: Partial<typeof whatsappPhones.$inferInsert>, id = phone) => fx.db.update(whatsappPhones).set(over).where(eq(whatsappPhones.id, id));

describe("handing out numbers", () => {
  it("one number at a time, in the uploaded order, at the phone's speed; the campaign ends with the last", async () => {
    const id = await campaign(2);
    const first = await sync();
    expect(first.jobs).toEqual([
      { claim: expect.any(String), phoneId: phone, mobile: num(0), parts: [{ kind: "text", text: "Hi n0" }] },
    ]);
    expect(first.nextMs).toBe(15_000); // 4 a minute
    // Told of the result at once, it still waits its turn.
    const early = await sync({ results: [result(first.jobs[0], "sent")] }, later(5));
    expect(early).toMatchObject({ jobs: [], nextMs: 10_000, changed: [fx.miamiId] });
    const second = await sync({}, later(15));
    expect(second.jobs.map((j) => j.mobile)).toEqual([num(1)]);
    const end = await sync({ results: [result(second.jobs[0], "sent")] }, later(17));
    expect(end).toMatchObject({ jobs: [], nextMs: IDLE_MS });
    expect(await states(id)).toEqual(["sent", "sent"]);
    expect(await campaignOf(id)).toMatchObject({ status: "done", finishedAt: later(17) });
  });

  it("each message of a number counts for the speed and the day's limit", async () => {
    const id = await campaign(3, { files: 3 });
    await setPhone({ perDay: 5 });
    const first = await sync();
    expect(first.jobs[0].parts).toEqual([
      { kind: "image", media: { url: "https://x/0", mimetype: "image/png", fileName: "0.png" }, caption: "Hi n0" },
      { kind: "image", media: { url: "https://x/1", mimetype: "image/png", fileName: "1.png" } },
      { kind: "image", media: { url: "https://x/2", mimetype: "image/png", fileName: "2.png" } },
    ]);
    expect(first.nextMs).toBe(45_000);
    // 2 left today, and the next number needs 3: it waits for tomorrow, without asking all the time.
    const full = await sync({ results: [result(first.jobs[0], "sent")] }, later(60));
    expect(full).toMatchObject({ jobs: [], nextMs: WORKING_MS });
    // Cairo's midnight is 22:00 UTC in December.
    expect((await sync({}, new Date("2026-12-13T21:59:00Z"))).jobs).toEqual([]);
    expect((await sync({}, new Date("2026-12-13T22:01:00Z"))).jobs[0].mobile).toBe(num(1));
    expect(await states(id)).toEqual(["sent", "sending", "pending"]);
  });

  it("sends only in the phone's hours, and says when to come back", async () => {
    await campaign(1);
    await setPhone({ fromMinute: 13 * 60, toMinute: 14 * 60 });
    expect(await sync()).toMatchObject({ jobs: [], nextMs: IDLE_MS === 1_800_000 ? 1_800_000 : IDLE_MS });
    expect(await sync({}, later(50 * 60))).toMatchObject({ jobs: [], nextMs: 10 * 60_000 });
    expect((await sync({}, later(2 * 3600))).jobs).toEqual([]);
    expect((await sync({}, later(3600))).jobs).toHaveLength(1);
  });

  it("several phones share one campaign, never the same number; only the picked ones when some are", async () => {
    const two = await makePhone(fx, fx.miamiId, sender);
    const seouf = await makePhone(fx, fx.seoufId, sender);
    const id = await campaign(5);
    const all = { phones: [report(), report(two), report(seouf)] };
    const a = await sync(all);
    expect(new Set(a.jobs.map((j) => j.phoneId))).toEqual(new Set([phone, two]));
    expect(a.jobs.map((j) => j.mobile).sort()).toEqual([num(0), num(1)]);

    await fx.db.update(campaigns).set({ allPhones: false }).where(eq(campaigns.id, id));
    await fx.db.insert(campaignPhones).values({ campaignId: id, phoneId: two, centerId: fx.miamiId });
    const b = await sync({ ...all, results: a.jobs.map((j) => result(j, "sent")) }, later(60));
    expect(b.jobs.map((j) => [j.phoneId, j.mobile])).toEqual([[two, num(2)]]);
  });

  it("nothing to a phone that is off, stopped, offline, busy or reports an older link", async () => {
    await campaign(3);
    for (const [why, over, rep] of [
      ["off", { enabled: false }, {}],
      ["stopped", { enabled: true, stopReason: "refused" }, {}],
      ["offline", { stopReason: null }, { state: "offline", ready: false }],
      ["busy", { state: "connected" }, { ready: false }],
      ["older link", { state: "connected" }, { link: "2026-11-01T00:00:00.000Z" }],
    ] as const) {
      await setPhone(over);
      expect((await sync({ phones: [report(phone, rep)] })).jobs, why).toEqual([]);
    }
    await setPhone({ state: "connected" });
    expect((await sync()).jobs).toHaveLength(1);
  });

  it("a paused campaign gives no more numbers; the one started first goes first", async () => {
    const second = await campaign(1);
    const first = await campaign(1, { startedAt: later(-3600) });
    const a = await sync();
    expect(await states(first)).toEqual(["sending"]);
    await pauseCampaign(fx.db, owner, miami, second);
    expect((await sync({ results: [result(a.jobs[0], "sent")] }, later(60))).jobs).toEqual([]);
    expect(await states(second)).toEqual(["pending"]);
  });
});

describe("never twice", () => {
  it("a hand-over that never arrived goes back in line and uses up none of the day's limit", async () => {
    const id = await campaign(1);
    await sync();
    expect(await states(id)).toEqual(["sending"]);
    const again = await sync({}, later(60)); // it doesn't know the claim
    expect(again.jobs[0].mobile).toBe(num(0));
    expect(await fx.db.select().from(phoneSends).where(eq(phoneSends.phoneId, phone))).toHaveLength(1);
  });

  it("one still in its hands stays; without a list of them nothing is given back", async () => {
    const id = await campaign(1);
    const { jobs } = await sync();
    const busy = { phones: [report(phone, { ready: false })], busy: [jobs[0].claim] };
    await sync(busy, later(60));
    await sync({ ...busy, busy: undefined }, later(120));
    expect(await states(id)).toEqual(["sending"]);
    // Named in a result that can't be read, it is still in its hands.
    await sync({ results: [{ claim: jobs[0].claim, outcome: "from the future" }] }, later(180));
    expect(await states(id)).toEqual(["sending"]);
  });

  it("a result told again, or after the number was sent again, changes nothing", async () => {
    const id = await campaign(2);
    const { jobs } = await sync();
    await sync({ results: [result(jobs[0], "sent")] }, later(2));
    await sync({ results: [result(jobs[0], "failed", { error: "no" })] }, later(4));
    expect((await numbers(id))[0]).toMatchObject({ status: "sent", error: null });
  });

  it("a check-in held up on the way changes nothing once a newer one was taken in", async () => {
    const id = await campaign(2);
    const old = { version: "1.1.0", turn: ++turn, phones: [report()], results: [], busy: [] };
    const { jobs } = await sync();
    // It knows nothing of the number handed out since, which is being sent right now.
    expect(await syncSender(fx.db, sender, old, later(60))).toEqual({ stale: turn });
    expect(await syncSender(fx.db, sender, { ...old, turn: undefined }, later(60))).toEqual({ stale: turn });
    expect((await numbers(id)).map((r) => [r.status, r.queuedUuid])).toEqual([["sending", jobs[0].claim], ["pending", null]]);
  });

  it("another computer can't give back or report a claim that isn't its own phones'", async () => {
    const id = await campaign(1);
    await sync();
    const other = await makeSender(fx, "Other");
    await sync({ phones: [] }, later(10), other);
    expect(await states(id)).toEqual(["sending"]);
  });

  it("silent for 15 minutes: failed for a person to check, and its late word is still taken", async () => {
    const id = await campaign(1);
    const { jobs } = await sync();
    await settleStale(fx.db, fx.miamiId, new Date(NOON.getTime() + STALE_MS - 1000));
    expect(await states(id)).toEqual(["sending"]);
    await settleStale(fx.db, fx.miamiId, new Date(NOON.getTime() + STALE_MS + 1000));
    expect((await numbers(id))[0]).toMatchObject({ status: "failed", error: interruptedError(0, 1) });
    expect((await campaignOf(id)).status).toBe("done");
    await sync({ results: [result(jobs[0], "sent")] }, later(3600));
    expect(await states(id)).toEqual(["sent"]);
  });

  it("silent, then heard to have sent nothing: stays failed but as a clear refusal, never back in line", async () => {
    const id = await campaign(1);
    const { jobs } = await sync();
    await settleStale(fx.db, undefined, later(3600));
    await sync({ results: [result(jobs[0], "notSent")] }, later(3700));
    expect((await numbers(id))[0]).toMatchObject({ status: "failed", error: refusedError("it could not be sent", 0, 1) });
  });

  it("a phone moved to another computer: what the old one had in hand is failed, not handed out again", async () => {
    const id = await campaign(1);
    await sync();
    const other = await makeSender(fx, "Other");
    await relinkPhone(fx.db, owner, phone, other, later(10));
    expect((await numbers(id))[0]).toMatchObject({ status: "failed", error: interruptedError(0, 1) });
  });
});

describe("results", () => {
  const run = async (outcome: string, over: Record<string, unknown> = {}, files = 0) => {
    const id = await campaign(1, { files });
    const { jobs } = await sync();
    await sync({ results: [result(jobs[0], outcome, over)], phones: [report(phone, { ready: false })] }, later(5));
    return { id, row: (await numbers(id))[0] };
  };

  it("refused, not on WhatsApp and no clear answer end the number, each with its reason", async () => {
    expect((await run("failed", { error: "blocked", taken: 1 }, 2)).row).toMatchObject({ status: "failed", partsSent: 1, error: refusedError("blocked", 1, 2) });
    await setPhone({ nextAt: null });
    expect((await run("noWhatsApp")).row).toMatchObject({ status: "failed", error: NOT_ON_WHATSAPP });
    await setPhone({ nextAt: null });
    expect((await run("unsure", { error: "timed out" })).row).toMatchObject({ status: "failed", error: unsureError("timed out", 0, 1) });
  });

  it("not sent goes back in line, carrying on from the message it reached", async () => {
    const { id, row } = await run("notSent", { taken: 1 }, 3);
    expect(row).toMatchObject({ status: "pending", partsSent: 1, phoneId: null, queuedUuid: null, error: null });
    expect((await fx.db.select().from(phoneSends).where(eq(phoneSends.phoneId, phone)))[0].messages).toBe(1);
    const { jobs } = await sync({}, later(120));
    expect(jobs[0].parts.map((p) => (p.kind === "text" ? "" : p.media.url))).toEqual(["https://x/1", "https://x/2"]);
    await sync({ results: [result(jobs[0], "sent")] }, later(130));
    expect((await numbers(id))[0]).toMatchObject({ status: "sent", partsSent: 3 });
  });

  it(`not sent ${MAX_ATTEMPTS} times over is failed, so it can't hold up the rest`, async () => {
    const id = await campaign(1);
    await fx.db.update(campaignRecipients).set({ attempts: MAX_ATTEMPTS - 1 });
    const { jobs } = await sync();
    await sync({ results: [result(jobs[0], "notSent")] }, later(5));
    expect(await states(id)).toEqual(["failed"]);
  });

  it("a file that can't be read pauses that campaign, with the number still in line", async () => {
    const { id, row } = await run("fileFailed", {}, 1);
    expect(row.status).toBe("pending");
    expect(await campaignOf(id)).toMatchObject({ status: "paused", pausedReason: "fileFailed" });
  });

  it("cancelled while a number is being sent: it keeps its result, or is skipped when nothing went", async () => {
    const id = await campaign(2);
    const a = await sync();
    await cancelCampaign(fx.db, owner, miami, id);
    await sync({ results: [result(a.jobs[0], "sent")] }, later(5));
    expect(await states(id)).toEqual(["sent", "skipped"]);

    const cut = await campaign(1, { files: 2 });
    const b = await sync({}, later(60));
    await cancelCampaign(fx.db, owner, miami, cut);
    await sync({ results: [result(b.jobs[0], "notSent", { taken: 1 })] }, later(65));
    expect((await numbers(cut))[0]).toMatchObject({ status: "failed", error: cancelledError(1, 2) });
  });

  it(`${REFUSALS_STOP} in a row that didn't go through stop the phone; one sent in between starts the count again`, async () => {
    await campaign(20);
    let at = 0;
    const next = async (outcome: string) => {
      const { jobs } = await sync({}, later((at += 60)));
      await sync({ results: [result(jobs[0], outcome, { error: "no" })], phones: [report(phone, { ready: false })] }, later(at + 1));
    };
    for (let i = 0; i < REFUSALS_STOP - 1; i++) await next(i % 2 ? "unsure" : "failed");
    await next("sent");
    // A number without WhatsApp says nothing against the phone.
    for (let i = 0; i < REFUSALS_STOP + 1; i++) await next("noWhatsApp");
    expect(await phoneRow()).toMatchObject({ refusals: 0, stopReason: null });
    for (let i = 0; i < REFUSALS_STOP; i++) await next("failed");
    expect(await phoneRow()).toMatchObject({ stopReason: "refused" });
    expect((await sync({}, later(at + 600))).jobs).toEqual([]);
    const log = await fx.db.select().from(activityLog).where(eq(activityLog.action, "whatsapp_phone.autoStop"));
    expect(log).toHaveLength(1);
    expect(log[0]).toMatchObject({ userId: null, entityId: phone, details: { name: "Phone", why: "refused" } });
  });

  it("restricted by WhatsApp: the phone stops at once and another carries on with the number", async () => {
    const two = await makePhone(fx, fx.miamiId, sender);
    const id = await campaign(1);
    const { jobs } = await sync();
    const next = await sync({ phones: [report(), report(two)], results: [result(jobs[0], "restricted")] }, later(5));
    expect((await phoneRow()).stopReason).toBe("restricted");
    expect(next.jobs).toMatchObject([{ phoneId: two, mobile: num(0) }]);
    expect(await states(id)).toEqual(["sending"]);
  });
});

describe("test messages", () => {
  const ask = async (over: Partial<typeof whatsappTests.$inferInsert> = {}) =>
    (await fx.db.insert(whatsappTests).values({ centerId: fx.miamiId, mobile: num(9), message: "Hi {name}", createdAt: NOON, ...over }).returning())[0].id;
  const test = async (id: string) => (await fx.db.select().from(whatsappTests).where(eq(whatsappTests.id, id)))[0];

  it("goes ahead of the campaigns, outside the hours too, and counts for the day", async () => {
    await campaign(1);
    await setPhone({ fromMinute: 0, toMinute: 60, nextAt: later(600) });
    const id = await ask();
    const { jobs } = await sync();
    expect(jobs).toMatchObject([{ mobile: num(9), parts: [{ kind: "text", text: "Hi تجربة" }] }]);
    await sync({ results: [result(jobs[0], "sent")] }, later(3));
    expect(await test(id)).toMatchObject({ status: "sent", phoneId: phone });
    expect(await fx.db.select().from(phoneSends)).toHaveLength(1);
  });

  it("keeps why it failed; one nobody took in two minutes is given up", async () => {
    const id = await ask();
    const { jobs } = await sync();
    await sync({ results: [result(jobs[0], "noWhatsApp")] }, later(3));
    expect(await test(id)).toMatchObject({ status: "failed", error: NOT_ON_WHATSAPP });
    const file = await ask({ createdAt: later(10) });
    const next = await sync({}, later(60));
    await sync({ results: [result(next.jobs[0], "fileFailed")] }, later(63));
    expect(await test(file)).toMatchObject({ status: "failed", error: MISSING_FILE });
    const old = await ask({ createdAt: later(-200) });
    expect((await sync({}, later(120))).jobs).toEqual([]);
    expect((await test(old)).status).toBe("failed");
  });

  it("one whose hand-over was lost is handed out again", async () => {
    await ask();
    await sync();
    expect((await sync({}, later(20))).jobs).toHaveLength(1);
  });
});

describe("linking", () => {
  const link = later(300).toISOString();
  beforeEach(() => setPhone({ state: "linking", mobile: null, linkUntil: later(300) }));

  it("shows the computer's code, then the number once it is scanned", async () => {
    expect(await sync({ phones: [] })).toMatchObject({ phones: [{ id: phone, want: "link", link }], nextMs: 3000 });
    await sync({ phones: [report(phone, { link, state: "linking", qr: "code-1", ready: false })] });
    expect((await phoneRow()).qr).toBe("code-1");
    const done = await sync({ phones: [report(phone, { link, mobile: "201012345678" })] }, later(30));
    expect(done.phones).toEqual([{ id: phone, want: "run", link }]);
    expect(await phoneRow()).toMatchObject({ state: "connected", mobile: "201012345678", qr: null });
  });

  it("nobody scanned it in time: over, and the computer drops it", async () => {
    const over = await sync({ phones: [report(phone, { link, state: "linking", qr: "code", ready: false })] }, later(301));
    expect(over.phones[0].want).toBe("off");
    expect(await phoneRow()).toMatchObject({ state: "unlinked", qr: null });
  });

  it("a number linked here already is refused as a duplicate; one that is no longer linked gives it up", async () => {
    const other = await makePhone(fx, fx.seoufId, sender, { mobile: "201012345678" });
    const both = { phones: [report(phone, { link, mobile: "201012345678" }), report(other)] };
    const answer = await sync(both);
    expect(answer.phones.find((p) => p.id === phone)?.want).toBe("off");
    expect(await phoneRow()).toMatchObject({ state: "unlinked", duplicate: true, mobile: null });

    await setPhone({ state: "unlinked" }, other);
    await setPhone({ state: "linking", duplicate: false });
    await sync(both);
    expect(await phoneRow()).toMatchObject({ state: "connected", mobile: "201012345678" });
    expect((await phoneRow(other)).mobile).toBeNull();
  });

  it("the word of an earlier link doesn't count for the new one", async () => {
    await sync({ phones: [report(phone, { mobile: "201012345678" })] });
    expect(await phoneRow()).toMatchObject({ state: "linking", mobile: null });
  });

  it("logged out from the phone itself: unlinked till a person links it again", async () => {
    await setPhone({ state: "connected", mobile: "201012345678" });
    await sync({ phones: [report(phone, { link, state: "unlinked", ready: false })] });
    expect((await phoneRow()).state).toBe("unlinked");
    expect((await sync({ phones: [report(phone, { link })] })).phones[0].want).toBe("off");
  });

  it("a computer that has just started and not connected yet: offline", async () => {
    await setPhone({ state: "connected", mobile: "201012345678" });
    await sync({ phones: [] });
    expect((await phoneRow()).state).toBe("offline");
  });
});

describe("the check-in itself", () => {
  it("null for a computer that was removed; rubbish never fails it", async () => {
    expect(await syncSender(fx.db, crypto.randomUUID(), {})).toBeNull();
    for (const body of [null, 5, "x", [], { turn: "9" }]) expect(await syncSender(fx.db, sender, body, NOON)).toEqual({ stale: 0 });
    for (const body of [{ phones: 3, results: [null, 7, {}], busy: ["x", null] }, { phones: [{}, report()], results: "no" }]) {
      expect(await syncSender(fx.db, sender, { turn: ++turn, ...body }, NOON)).toMatchObject({ phones: [{ id: phone }] });
    }
  });

  it("keeps the app's version and when it was heard of", async () => {
    await sync({ version: "1.1.0" }, later(7));
    const [row] = await fx.db.select().from(whatsappSenders).where(eq(whatsappSenders.id, sender));
    expect(row).toMatchObject({ appVersion: "1.1.0", lastSeenAt: later(7) });
  });

  it("the daily tidy-up closes silent numbers and forgets old hand-overs and tests, never today's", async () => {
    const id = await campaign(1);
    await sync();
    await fx.db.insert(phoneSends).values({ id: crypto.randomUUID(), centerId: fx.miamiId, phoneId: phone, messages: 1, at: later(-4 * 86_400) });
    await fx.db.insert(whatsappTests).values({ centerId: fx.miamiId, mobile: num(9), message: "Hi", createdAt: later(-2 * 86_400) });
    await dailySettle(fx.db, later(3600));
    expect(await states(id)).toEqual(["failed"]);
    expect(await fx.db.select().from(phoneSends).where(and(eq(phoneSends.phoneId, phone)))).toHaveLength(1);
    expect(await fx.db.select().from(whatsappTests)).toHaveLength(0);
  });
});
