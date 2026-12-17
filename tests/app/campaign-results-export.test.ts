import ExcelJS from "exceljs";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { campaignRecipients, campaigns } from "@/db/schema";
import ar from "@/i18n/dictionaries/ar.json";
import en from "@/i18n/dictionaries/en.json";
import { NO_RESULT } from "@/lib/campaigns/parts";
import { readSheet } from "@/lib/campaigns/read-sheet";
import { buildRecipients, guessColumns, loadInternational } from "@/lib/campaigns/recipients";
import type { Actor } from "@/server/actor";
import type { CenterScope } from "@/server/scope";
import { createFixture, makeActor, type Fixture } from "../helpers/fixtures";
import { testScope } from "../helpers/scope";

const h = vi.hoisted(() => ({
  fx: null as unknown as Fixture,
  actor: null as Actor | null,
  scope: null as unknown as CenterScope,
}));

vi.mock("server-only", () => ({}));
vi.mock("@/db/client", () => ({
  get db() {
    return h.fx.db;
  },
}));
vi.mock("@/server/log", () => ({ logServerError: vi.fn() }));
vi.mock("next/server", () => ({ after: () => {} }));
vi.mock("@/server/session", () => ({
  getActor: async () => h.actor,
  getCenterScope: async () => h.scope,
}));

import { GET } from "@/app/api/campaigns/results/route";

const t = ar.client.campaigns;
let viewer: Actor;
let noView: Actor;
let miami: CenterScope;
let seouf: CenterScope;
let id: string;

const call = (query: string) => GET(new Request(`http://localhost/api/campaigns/results?${query}`));
const SENT_AT = new Date("2026-12-17T19:05:00Z");

async function rowsOf(res: Response): Promise<string[][]> {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(await res.arrayBuffer());
  const sheet = wb.worksheets[0];
  const out: string[][] = [];
  sheet.eachRow((row) => out.push((row.values as unknown[]).slice(1).map((v) => (v == null ? "" : String(v)))));
  return out;
}

beforeAll(async () => {
  h.fx = await createFixture();
  const fx = h.fx;
  viewer = await makeActor(fx, { role: "staff", center: "miami", username: "viewer", permissions: ["campaigns.view"] });
  noView = await makeActor(fx, { role: "staff", center: "miami", username: "noview", permissions: [] });
  miami = await testScope(fx, fx.miamiId);
  seouf = await testScope(fx, fx.seoufId);
  const [c] = await fx.db
    .insert(campaigns)
    .values({ centerId: fx.miamiId, name: "عروض الترم", message: "أهلاً", status: "done", startedAt: SENT_AT })
    .returning();
  id = c.id;
  await fx.db.insert(campaignRecipients).values([
    { campaignId: id, centerId: fx.miamiId, position: 1, mobile: "01112345678", name: "منى", status: "sent", sentAt: SENT_AT },
    { campaignId: id, centerId: fx.miamiId, position: 2, mobile: "01012345678", name: null, status: "failed", error: "Not on WhatsApp." },
    { campaignId: id, centerId: fx.miamiId, position: 3, mobile: "+966501234567", name: "Sara", status: "skipped" },
    {
      campaignId: id,
      centerId: fx.miamiId,
      position: 4,
      mobile: "01212345678",
      name: "=HYPERLINK(\"x\")",
      status: "failed",
      partsSent: 1,
      error: NO_RESULT,
      queuedAt: SENT_AT,
    },
  ]);
});

describe("GET /api/campaigns/results", () => {
  it("is the campaign's numbers in upload order, with each one's result and reason, as an Excel file", async () => {
    h.actor = viewer;
    h.scope = miami;
    const res = await call(`id=${id}`);
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toContain("spreadsheetml");
    expect(res.headers.get("Content-Disposition")).toMatch(/^attachment; filename="campaign-results-\d{4}-\d{2}-\d{2}\.xlsx"/);
    expect(res.headers.get("Cache-Control")).toBe("private, no-store");
    const rows = await rowsOf(res);
    expect(rows[0]).toEqual([t.template.name, t.template.phone, t.results.result, t.results.reason, t.results.time]);
    expect(rows.slice(1).map((r) => r.slice(0, 4))).toEqual([
      ["منى", "01112345678", t.recipientStatus.sent, ""],
      ["", "01012345678", t.recipientStatus.failed, "Not on WhatsApp."],
      ["Sara", "+966501234567", t.recipientStatus.skipped, ""],
      ["=HYPERLINK(\"x\")", "01212345678", t.recipientStatus.unconfirmed, NO_RESULT],
    ]);
    expect(rows[1][4]).not.toBe("");
    expect(rows[2][4]).toBe("");
  });

  it("can be uploaded as it is into a new campaign: the name and phone columns are found", async () => {
    h.actor = viewer;
    h.scope = miami;
    const res = await call(`id=${id}&status=failed`);
    const table = await readSheet({ name: "results.xlsx", bytes: await res.arrayBuffer() });
    const cols = guessColumns(table.headers, table.rows, await loadInternational());
    expect(cols).toEqual({ phone: 1, name: 0 });
    const { recipients } = buildRecipients(table, { phone: 1, name: 0 }, await loadInternational());
    expect(recipients.map((r) => r.mobile)).toEqual(["01012345678"]);
  });

  it("holds only the numbers of the chosen status; an unknown status means all", async () => {
    h.actor = viewer;
    h.scope = miami;
    expect((await rowsOf(await call(`id=${id}&status=unconfirmed`))).slice(1).map((r) => r[1])).toEqual(["01212345678"]);
    expect((await rowsOf(await call(`id=${id}&status=pending`))).slice(1)).toEqual([]);
    expect(await rowsOf(await call(`id=${id}&status=nope`))).toHaveLength(5);
  });

  it("is in the person's own language", async () => {
    h.actor = { ...viewer, locale: "en" };
    h.scope = miami;
    const rows = await rowsOf(await call(`id=${id}`));
    expect(rows[0]).toEqual([
      en.client.campaigns.template.name,
      en.client.campaigns.template.phone,
      en.client.campaigns.results.result,
      en.client.campaigns.results.reason,
      en.client.campaigns.results.time,
    ]);
    expect(rows[1][2]).toBe(en.client.campaigns.recipientStatus.sent);
  });

  it("is a plain 404 without the right, out of the branch, signed out, or for a bad id", async () => {
    for (const [actor, scope, q] of [
      [noView, miami, `id=${id}`],
      [viewer, seouf, `id=${id}`],
      [null, miami, `id=${id}`],
      [viewer, miami, "id=nope"],
      [viewer, miami, ""],
    ] as const) {
      h.actor = actor;
      h.scope = scope;
      const res = await call(q);
      expect(res.status).toBe(404);
      expect(res.headers.get("Cache-Control")).toBe("private, no-store");
    }
  });
});
