import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { campaignAttachments, campaignRecipients, campaigns, phoneSends, whatsappPhones, whatsappSenders } from "@/db/schema";
import { cairoDate, cairoMinute } from "@/lib/cairo-today";
import { UNCLEAR_STARTS } from "@/lib/campaigns/parts";
import { createEngine } from "../../../desktop/lib/sender/engine.js";
import { Journal } from "../../../desktop/lib/sender/journal.js";
import { createFixture, type Fixture } from "../../helpers/fixtures";
import { LINKED_AT, makePhone, makeSender } from "../../helpers/phones";

vi.mock("server-only", () => ({}));
import { syncSender, type SyncAnswer } from "@/server/whatsapp/sync";

const rng = (seed: number) => () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

let fx: Fixture;
const dir = mkdtempSync(join(tmpdir(), "saqr-chaos-"));
beforeAll(async () => {
  fx = await createFixture();
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

/** Time that only moves when nothing is left to do now. */
function clock(start: number) {
  let now = start;
  let id = 0;
  const queue = new Map<number, { at: number; fn: () => void }>();
  const timers = {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- a number here, a Timeout in the app
    set: (fn: () => void, ms: number): any => {
      queue.set(++id, { at: now + Math.max(0, ms), fn });
      return id;
    },
    clear: (t: number | null) => void (t !== null && queue.delete(t)),
    sleep: (ms: number) => new Promise<void>((resolve) => void timers.set(resolve, ms)),
  };
  return {
    timers,
    now: () => new Date(now),
    /** Runs the next thing due; false when nothing is waiting. */
    step: () => {
      const next = [...queue].sort((a, b) => a[1].at - b[1].at || a[0] - b[0])[0];
      if (!next) return false;
      queue.delete(next[0]);
      now = Math.max(now, next[1].at);
      next[1].fn();
      return true;
    },
  };
}

/** The real desktop engine and the real server code, with a computer, a line and phones that let them down. */
let totalCrashes = 0;
describe("campaigns sent from several phones through random trouble", () => {
  it.each(Array.from({ length: 14 }, (_, i) => i + 1))("seed %i", async (seed) => {
    const rand = rng(seed);
    const trouble = [0, 0.05, 0.15][seed % 3];
    await fx.db.delete(campaigns);
    await fx.db.delete(whatsappPhones);
    await fx.db.delete(whatsappSenders);
    const time = clock(Date.parse("2026-12-13T07:00:00Z"));
    const sender = await makeSender(fx);
    const limits = [
      { perDay: 12, perMinute: 4, fromMinute: 540, toMinute: 1260 },
      { perDay: 7, perMinute: 1, fromMinute: 600, toMinute: 900 },
      { perDay: 30, perMinute: 10, fromMinute: 0, toMinute: 1440 },
    ].slice(0, 1 + (seed % 3));
    const phones = new Map<string, (typeof limits)[number]>();
    for (const l of limits) phones.set(await makePhone(fx, fx.miamiId, sender, l), l);
    const [c] = await fx.db
      .insert(campaigns)
      .values({ centerId: fx.miamiId, name: "x", message: "hi", status: "sending", startedAt: time.now() })
      .returning();
    const pics = seed % 4;
    if (pics) {
      await fx.db.insert(campaignAttachments).values(
        Array.from({ length: pics }, (_, position) => ({
          campaignId: c.id, centerId: fx.miamiId, position, kind: "image" as const, url: `https://x/${position}`, fileName: `${position}.png`, mimetype: "image/png",
        })),
      );
    }
    const people = 14;
    await fx.db.insert(campaignRecipients).values(
      Array.from({ length: people }, (_, i) => ({ campaignId: c.id, centerId: fx.miamiId, position: i, mobile: `010${String(i).padStart(8, "0")}` })),
    );

    /** What reached each person: one entry for every message that arrived. */
    const arrived = new Map<string, string[]>();
    const handed: { phone: string; at: Date }[] = [];
    let syncs = 0;
    let crashes = 0;
    const file = join(dir, `journal-${seed}.json`);

    /** The app, from its start to its crash. */
    const boot = () => {
      const mine: number[] = [];
      const life = { dead: false, end: () => { life.dead = true; mine.forEach((t) => time.timers.clear(t)); } };
      const online = new Map([...phones.keys()].map((p) => [p, true]));
      const journal = new Journal(file);
      const save = journal.save.bind(journal);
      journal.save = () => {
        if (life.dead) throw new Error("dead");
        if (rand() < trouble / 5) throw new Error("the disk is full");
        save();
      };
      const engine = createEngine({
        version: "test",
        now: () => time.now().getTime(),
        journal,
        // A crashed app's timers never fire again.
        timers: {
          ...time.timers,
          // eslint-disable-next-line @typescript-eslint/no-explicit-any -- a number here, a Timeout in the app
          set: (fn: () => void, ms: number): any => {
            const t = time.timers.set(fn, ms);
            mine.push(t);
            return t;
          },
          sleep: (ms: number) => new Promise<void>((resolve) => void mine.push(time.timers.set(resolve, ms))),
        },
        sync: async (body: unknown): Promise<{ answer: SyncAnswer } | { stale: number }> => {
          syncs++;
          try {
            if (life.dead) throw new Error("the request was lost");
            if (rand() < trouble) {
              // Lost on the way, or only held up: then it arrives after newer ones, even after a crash.
              const late = JSON.parse(JSON.stringify(body));
              if (rand() < 0.5) {
                time.timers.set(() => {
                  syncs++;
                  void syncSender(fx.db, sender, late, time.now()).finally(() => syncs--);
                }, 5_000 + rand() * 60_000);
              }
              throw new Error("the request was lost");
            }
            const answer = await syncSender(fx.db, sender, JSON.parse(JSON.stringify(body)), time.now());
            if (life.dead || rand() < trouble) throw new Error("the answer was lost");
            return "stale" in answer! ? answer : { answer: answer! };
          } finally {
            syncs--;
          }
        },
        phones: {
          apply: async () => {
            for (const p of phones.keys()) if (rand() < trouble) online.set(p, !online.get(p));
          },
          report: () => [...phones.keys()].map((id) => ({ id, link: LINKED_AT.toISOString(), state: online.get(id) ? "connected" : "offline", mobile: null })),
          send: async (phone: string, mobile: string, part: { kind: string; text?: string; media?: { url: string } }) => {
            await time.timers.sleep(1500);
            if (life.dead) return new Promise(() => {});
            if (!online.get(phone)) return { outcome: "notSent" };
            const x = rand();
            if (x < trouble / 3) return { outcome: "notSent", error: "offline" };
            if (x < trouble / 2) return { outcome: "failed", error: "refused" };
            if (x < trouble / 1.8) return { outcome: "noWhatsApp" };
            const reaches = x > trouble / 1.5 || rand() < 0.5;
            if (reaches) {
              arrived.set(mobile, [...(arrived.get(mobile) ?? []), part.media?.url ?? "text"]);
              handed.push({ phone, at: time.now() });
            }
            await time.timers.sleep(400);
            if (life.dead) return new Promise(() => {});
            return x > trouble ? { outcome: "sent" } : { outcome: "unsure", error: "no answer" };
          },
        },
      });
      engine.start();
      return { engine, life };
    };

    let app = boot();
    let done = false;
    for (let i = 0; i < 4_000 && !done; i++) {
      if (trouble > 0 && rand() < trouble / 4) {
        app.life.end();
        crashes++;
        app = boot();
      }
      time.step();
      do await new Promise((r) => setImmediate(r));
      while (syncs > 0);
      if (i % 25 === 0) {
        // A phone that stopped by itself is turned on again by a person.
        await fx.db.update(whatsappPhones).set({ stopReason: null, refusals: 0 });
        const [now] = await fx.db.select({ status: campaigns.status }).from(campaigns);
        done = now.status === "done";
      }
    }
    app.life.end();
    expect(done, "the campaign ends").toBe(true);

    const all = await fx.db.select().from(campaignRecipients).where(eq(campaignRecipients.campaignId, c.id));
    const parts = pics ? Array.from({ length: pics }, (_, i) => `https://x/${i}`) : ["text"];
    for (const r of all) {
      const got = arrived.get(`${r.mobile}`) ?? [];
      expect(new Set(got).size, `${r.mobile} got a message twice`).toBe(got.length);
      expect(["sent", "failed"]).toContain(r.status);
      if (r.status === "sent") expect(got).toEqual(parts);
      // A clear failure means the rest really didn't arrive; an unclear one says so.
      const unclear = UNCLEAR_STARTS.some((s) => r.error?.startsWith(s));
      if (r.status === "failed" && !unclear) expect(got).toHaveLength(r.partsSent);
    }
    if (trouble === 0) expect(all.every((r) => r.status === "sent")).toBe(true);
    totalCrashes += crashes;

    // No phone went over its day's limit or outside its hours.
    for (const [id, l] of phones) {
      const days = new Map<string, number>();
      for (const s of await fx.db.select().from(phoneSends).where(eq(phoneSends.phoneId, id))) {
        days.set(cairoDate(s.at), (days.get(cairoDate(s.at)) ?? 0) + s.messages);
        const minute = cairoMinute(s.at);
        expect(minute >= l.fromMinute && minute < l.toMinute, `sent at minute ${minute}`).toBe(true);
      }
      for (const n of days.values()) expect(n).toBeLessThanOrEqual(l.perDay);
      const mine = handed.filter((s) => s.phone === id);
      const reallySent = new Map<string, number>();
      for (const s of mine) reallySent.set(cairoDate(s.at), (reallySent.get(cairoDate(s.at)) ?? 0) + 1);
      for (const n of reallySent.values()) expect(n).toBeLessThanOrEqual(l.perDay);
    }
  }, 60_000);

  it("really crashed the app along the way", () => expect(totalCrashes).toBeGreaterThan(5));
});
