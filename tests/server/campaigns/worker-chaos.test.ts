import { eq } from "drizzle-orm";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { campaignAttachments, campaignRecipients, campaignSends, campaigns, whatsappConnections } from "@/db/schema";
import type { Hypersender, QueuedResult, SendResult } from "@/server/whatsapp/hypersender";
import { createFixture, type Fixture } from "../../helpers/fixtures";
vi.mock("server-only", () => ({}));
import { hasUnsentWork, branchesWithWork, runWorkerBatch } from "@/server/campaigns/worker";
import { nextMove } from "@/server/campaigns/send-policy";

const rng = (seed: number) => () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
let fx: Fixture;
const chaos = { on: false, rand: Math.random, p: 0, drops: 0 };
beforeAll(async () => {
  fx = await createFixture();
  const client = (fx.db as unknown as { $client: Record<string, (...a: unknown[]) => Promise<unknown>> }).$client;
  const lost = () => (chaos.drops++, new Error("Connection terminated unexpectedly"));
  for (const name of ["query", "transaction"]) {
    const real = client[name].bind(client);
    client[name] = async (...a: unknown[]) => {
      if (!chaos.on) return real(...a);
      const read = name === "query" && /^\s*select/i.test(String(a[0]));
      for (let tries = 0; ; tries++) {
        const before = chaos.rand() < chaos.p;
        if (before) { if (read && tries < 2) continue; throw lost(); }
        const r = await real(...a);
        if (chaos.rand() < chaos.p) { if (read && tries < 2) continue; throw lost(); }
        return r;
      }
    };
  }
});

/** Whole campaigns against a fake Hypersender with random errors and a database that drops now and then. */
describe("whole campaigns with random trouble", () => {
  it.each(Array.from({ length: 12 }, (_, i) => i + 1))("seed %i", async (seed) => {
    const rand = rng(seed);
    chaos.on = false; chaos.rand = rand; chaos.drops = 0;
    chaos.p = [0, 0.01, 0.05, 0.15][seed % 4];
    const errs = vi.spyOn(console, "error").mockImplementation(() => {});
    await fx.db.delete(campaigns); await fx.db.delete(campaignSends); await fx.db.delete(whatsappConnections);
    await fx.db.insert(whatsappConnections).values({ centerId: fx.miamiId, instanceId: "9f1c2b3a-4d5e-4f60-8a7b-1c2d3e4f5a6b", tokenCipher: "x", perMinute: 20 });
    let t = Date.parse("2026-12-13T10:00:00Z");
    const [c] = await fx.db.insert(campaigns).values({ centerId: fx.miamiId, name: "x", message: "hi", status: "sending", startedAt: new Date(t) }).returning();
    const pics = seed % 3;
    if (pics) await fx.db.insert(campaignAttachments).values(Array.from({ length: pics }, (_, i) => ({ campaignId: c.id, centerId: fx.miamiId, position: i, kind: "image" as const, url: `https://x/${i}`, fileName: `${i}.png`, mimetype: "image/png" })));
    const N = 60;
    await fx.db.insert(campaignRecipients).values(Array.from({ length: N }, (_, i) => ({ campaignId: c.id, centerId: fx.miamiId, position: i, mobile: `010${String(i).padStart(8, "0")}` })));
    const mode = [0.02, 0.1, 0.25][seed % 3];
    const taken: string[] = []; const maybe = new Set<string>(); const results = new Map<string, { at: number; r: QueuedResult }>();
    let n = 0, calls = 0; const lookAt: number[] = [];
    const send = async (key: string): Promise<SendResult> => {
      calls++; t += 300;
      const x = rand();
      if (x < mode * 0.3) return { ok: false, retry: true, error: "HTTP 429" };
      if (x < mode * 0.5) { maybe.add(key); return { ok: false, retry: false, unsure: true, error: "timeout" }; }
      if (x < mode) return { ok: false, retry: false, error: "Not on WhatsApp." };
      taken.push(key); const id = `q-${++n}`;
      const y = rand();
      results.set(id, { at: t, r: y < 0.8 ? { state: "sent" } : y < 0.85 ? { state: "failed", error: "no" } : y < 0.95 ? { state: "retry", error: "Something went wrong" } : { state: "processing" } });
      return { ok: true, queuedUuid: id };
    };
    const client: Hypersender = {
      sendText: (chat) => send(`${chat}|text`),
      sendMedia: (_k, chat, m) => send(`${chat}|${m.fileName}`),
      queuedResult: async (id) => { t += 200; lookAt.push(t); const q = results.get(id)!; if (t - q.at > 12 * 60_000) return { state: "retry" }; return q.r; },
      checkConnection: async () => (rand() < 0.2 ? "down" : "ok"),
    };
    let quiet = 0, rounds = 0, resumes = 0; chaos.on = true;
    const started = t;
    for (; rounds < 3000; rounds++) {
      let end: "more" | "backoff" | "waiting" | "busy" | "failed" | "done"; let sent = 0;
      try {
        const r = await runWorkerBatch(fx.db, fx.miamiId, { sender: { client, perMinute: 20 }, now: () => new Date(t), sleep: async (ms) => void (t += ms), budgetMs: 38_000 });
        sent = r.sent;
        end = !r.leased ? (r.more ? "busy" : "done") : !r.more ? "done" : r.backoff ? "backoff" : r.onlyQueued ? "waiting" : "more";
      } catch { end = "failed"; }
      const move = nextMove({ end, sent } as never, quiet);
      if (!move) {
        chaos.on = false;
        const [row] = await fx.db.select().from(campaigns).where(eq(campaigns.id, c.id));
        if (row.status === "paused") { // a person presses resume
          expect(row.pausedReason).toBe("repeatedRefusals");
          if (++resumes > 60) throw new Error("pauses for ever");
          await fx.db.update(campaigns).set({ status: "sending", pausedReason: null }).where(eq(campaigns.id, c.id));
          chaos.on = true; quiet = 0; continue;
        }
        break;
      }
      quiet = move.quiet; t += move.pauseMs;
    }
    chaos.on = false; errs.mockRestore();
    const rows = await fx.db.select().from(campaignRecipients).where(eq(campaignRecipients.campaignId, c.id));
    const [row] = await fx.db.select().from(campaigns).where(eq(campaigns.id, c.id));
    const by = rows.reduce<Record<string, number>>((a, r) => ((a[r.status] = (a[r.status] ?? 0) + 1), a), {});
    const interrupted = rows.filter((r) => r.error?.startsWith("sending was interrupted")).length;
    expect(new Set(taken).size).toBe(taken.length); // nothing taken twice
    expect(interrupted).toBeLessThanOrEqual(chaos.p >= 0.15 ? 2 : 0);
    for (const k of maybe) expect(taken.filter((x) => x === k)).toHaveLength(0);
    expect(row.status).toBe("done");
    expect(Object.keys(by).every((s) => s === "sent" || s === "failed")).toBe(true);
    expect(await branchesWithWork(fx.db, fx.miamiId)).toEqual([]);
    expect(await hasUnsentWork(fx.db, fx.miamiId)).toBe(false);
    if (chaos.p === 0) for (let i = 3; i < lookAt.length; i++) expect(lookAt[i] - lookAt[i - 3]).toBeGreaterThanOrEqual(55_000);
    const got = new Set(taken.map((k) => k.split("|")[0]));
    for (const r of rows) if (r.status === "sent") expect(got.has(`2${r.mobile}@c.us`)).toBe(true);
  }, 120_000);
});
