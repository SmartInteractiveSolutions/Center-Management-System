import { and, eq, sql } from "drizzle-orm";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { activityLog, campaignAttachments, campaignRecipients, campaignSends, campaigns, whatsappConnections } from "@/db/schema";
import { NAME_TOKENS } from "@/lib/campaigns/message";
import { NO_RESULT, interruptedError, refusedError, unsureError } from "@/lib/campaigns/parts";
import { ForbiddenError, NotFoundError, ValidationError } from "@/lib/errors";
import { PERMISSIONS, type Permission } from "@/lib/permissions";
import type { Actor } from "@/server/actor";
import { sealSecret } from "@/server/crypto/secret-box";
import type { CenterScope } from "@/server/scope";
import { HYPERSENDER_BASE } from "@/server/whatsapp/hypersender";
import { createFixture, makeActor, type Fixture } from "../../helpers/fixtures";
import { testScope } from "../../helpers/scope";

const h = vi.hoisted(() => ({ kicks: [] as [string | undefined, string][], afters: [] as (() => unknown)[] }));

vi.mock("server-only", () => ({}));
// `after` needs a request; here it only records the callback, run by the test.
vi.mock("next/server", () => ({ after: (fn: () => unknown) => h.afters.push(fn) }));
vi.mock("@/server/campaigns/kick", () => ({
  kickWorker: async (centerId: string | undefined, mode: string) => {
    h.kicks.push([centerId, mode]);
  },
}));

import {
  RECIPIENTS_PER_PAGE,
  branchHasWhatsApp,
  cancelCampaign,
  createCampaign,
  deleteCampaign,
  getCampaign,
  listCampaigns,
  nudgeCampaign,
  nudgeSending,
  pauseCampaign,
  resendFailed,
  sendTestMessage,
  startCampaign,
} from "@/server/campaigns/campaigns";

const INSTANCE = "9f1c2b3a-4d5e-4f60-8a7b-1c2d3e4f5a6b";
const TOKEN = "fake-token-campaigns-0001";
const MEDIA = {
  url: "https://abc123.public.blob.vercel-storage.com/campaigns/flyer-x1y2.png",
  kind: "image",
  mimetype: "image/png",
  fileName: "flyer.png",
};

let fx: Fixture;
let owner: Actor;
let manager: Actor;
let staffAll: Actor;
let staffView: Actor;
let staffEdit: Actor;
let miami: CenterScope;
let seouf: CenterScope;
let all: CenterScope;

const staff = (username: string, permissions: Permission[]) =>
  makeActor(fx, { role: "staff", center: "miami", username, permissions });

beforeAll(async () => {
  fx = await createFixture();
  owner = await makeActor(fx, { role: "owner", username: "owner1" });
  manager = await makeActor(fx, { role: "manager", center: "miami", username: "mgr1" });
  staffAll = await staff("staffall", [...PERMISSIONS]);
  staffView = await staff("staffview", ["campaigns.view"]);
  staffEdit = await staff("staffedit", ["campaigns.view", "campaigns.edit"]);
  miami = await testScope(fx, fx.miamiId);
  seouf = await testScope(fx, fx.seoufId);
  all = await testScope(fx, "all");
});

const connect = (centerId: string) =>
  fx.db
    .insert(whatsappConnections)
    .values({ centerId, instanceId: INSTANCE, tokenCipher: sealSecret(TOKEN), perMinute: 10 })
    .onConflictDoNothing();

beforeEach(async () => {
  await fx.db.delete(campaigns);
  await fx.db.delete(campaignSends);
  await fx.db.delete(whatsappConnections);
  await fx.db.delete(activityLog).where(eq(activityLog.entity, "campaign"));
  await connect(fx.miamiId);
  h.kicks.length = 0;
  h.afters.length = 0;
});

const input = (over: Record<string, unknown> = {}) => ({
  name: "عروض الترم",
  message: `أهلاً ${NAME_TOKENS.ar}`,
  recipients: [
    { mobile: "01012345678", name: "منى" },
    { mobile: "01112345678", name: null },
  ],
  attachments: [],
  ...over,
});

/** The branch the builder was opened for: the scope's one branch. */
const branchOf = (scope: CenterScope) => (scope.kind === "one" ? scope.centerId : undefined);

const make = (over: Record<string, unknown> = {}, actor = manager, scope = miami) =>
  createCampaign(fx.db, actor, scope, { centerId: branchOf(scope), ...input(over) });

const logs = () => fx.db.select().from(activityLog).where(eq(activityLog.entity, "campaign"));

const attachmentsOf = (campaignId: string) =>
  fx.db
    .select({
      position: campaignAttachments.position,
      kind: campaignAttachments.kind,
      url: campaignAttachments.url,
      mimetype: campaignAttachments.mimetype,
      fileName: campaignAttachments.fileName,
      centerId: campaignAttachments.centerId,
    })
    .from(campaignAttachments)
    .where(eq(campaignAttachments.campaignId, campaignId))
    .orderBy(campaignAttachments.position);

const statusOf = async (id: string) =>
  (await fx.db.select({ s: campaigns.status }).from(campaigns).where(eq(campaigns.id, id)))[0]?.s;

const setStatus = (id: string, status: "draft" | "sending" | "paused" | "done" | "cancelled") =>
  fx.db.update(campaigns).set({ status }).where(eq(campaigns.id, id));

async function codeOf(p: Promise<unknown>): Promise<string> {
  const err = await p.then(
    () => null,
    (e: unknown) => e,
  );
  expect(err).toBeInstanceOf(ValidationError);
  return (err as ValidationError).payload.code;
}

describe("createCampaign", () => {
  it("saves a draft with its recipients and one activity row", async () => {
    const { id } = await make({ attachments: [MEDIA] });
    const [row] = await fx.db.select().from(campaigns).where(eq(campaigns.id, id));
    expect(row).toMatchObject({
      centerId: fx.miamiId,
      name: "عروض الترم",
      status: "draft",
      // The old single-attachment columns are no longer written.
      mediaUrl: null,
      createdBy: manager.userId,
      startedAt: null,
    });
    expect(await attachmentsOf(id)).toEqual([
      { position: 0, kind: "image", url: MEDIA.url, mimetype: "image/png", fileName: "flyer.png", centerId: fx.miamiId },
    ]);
    const rs = await fx.db.select().from(campaignRecipients).where(eq(campaignRecipients.campaignId, id));
    // `position` keeps the uploaded order.
    expect(rs.sort((a, b) => a.position - b.position).map((r) => [r.position, r.mobile, r.name, r.status, r.centerId])).toEqual([
      [0, "01012345678", "منى", "pending", fx.miamiId],
      [1, "01112345678", null, "pending", fx.miamiId],
    ]);
    const log = await logs();
    expect(log).toHaveLength(1);
    expect(log[0]).toMatchObject({ action: "campaign.create", entity: "campaign", entityId: id, centerId: fx.miamiId });
    expect(log[0].details).toEqual({ name: "عروض الترم", recipients: 2, attachments: ["image"] });
  });

  it("re-checks the numbers on the server: a bad one smuggled past the browser is dropped, duplicates count once", async () => {
    const { id } = await make({
      recipients: [
        { mobile: "1012345678", name: "  أحمد  " }, // lost leading zero: cleaned
        { mobile: "+20 101 234 5678", name: "dup" }, // the same number again
        { mobile: "0223456789", name: "landline" },
        { mobile: "not a number", name: "x" },
        { mobile: 42 },
        "01212345678",
        null,
        { mobile: "01512345678", name: "ن".repeat(200) },
      ],
    });
    const rs = await fx.db
      .select({ mobile: campaignRecipients.mobile, name: campaignRecipients.name })
      .from(campaignRecipients)
      .where(eq(campaignRecipients.campaignId, id));
    expect(rs.map((r) => r.mobile).sort()).toEqual(["01012345678", "01512345678"]);
    expect(rs.find((r) => r.mobile === "01012345678")?.name).toBe("أحمد");
    expect(Array.from(rs.find((r) => r.mobile === "01512345678")!.name!)).toHaveLength(80);
  });

  it("keeps numbers from other countries written with + or 00, as +E.164; +20 / 0020 stay Egyptian", async () => {
    const { id } = await make({
      recipients: [
        { mobile: "+966 50 123 4567", name: "Sara" },
        { mobile: "00971501234567", name: null },
        { mobile: "+966501234567", name: "dup" }, // the same number again
        { mobile: "0020 101 234 5678", name: "Ali" },
        { mobile: "+201012345678", name: "dup" },
        { mobile: "966501234567", name: "no code" },
        { mobile: "+9665012", name: "too short" },
      ],
    });
    const rs = await fx.db
      .select({ mobile: campaignRecipients.mobile, name: campaignRecipients.name, position: campaignRecipients.position })
      .from(campaignRecipients)
      .where(eq(campaignRecipients.campaignId, id))
      .orderBy(campaignRecipients.position);
    expect(rs).toEqual([
      { mobile: "+966501234567", name: "Sara", position: 0 },
      { mobile: "+971501234567", name: null, position: 1 },
      { mobile: "01012345678", name: "Ali", position: 2 },
    ]);
  });

  it("the database keeps campaign_recipients.mobile to 01XXXXXXXXX or +E.164 that isn't +20", async () => {
    const { id } = await make();
    const insert = (mobile: string, position: number) =>
      fx.db.insert(campaignRecipients).values({ campaignId: id, centerId: fx.miamiId, mobile, position });
    await insert("01512345678", 10);
    await insert("+966501234567", 11);
    await insert("+12025550123", 12);
    for (const [i, bad] of ["+201012345678", "+20", "966501234567", "+0966501234567", "+12345", "+1234567890123456", "abc", "0101234567", ""].entries()) {
      await expect(insert(bad, 20 + i), bad).rejects.toThrow();
    }
  });

  it("refuses no valid numbers (noRecipients) and more than 5,000 (tooManyRecipients)", async () => {
    expect(await codeOf(make({ recipients: [] }))).toBe("noRecipients");
    expect(await codeOf(make({ recipients: [{ mobile: "0223456789" }] }))).toBe("noRecipients");
    expect(await codeOf(make({ recipients: "01012345678" }))).toBe("noRecipients");
    const many = Array.from({ length: 5001 }, (_, i) => ({ mobile: `010${String(i).padStart(8, "0")}`, name: null }));
    expect(await codeOf(make({ recipients: many }))).toBe("tooManyRecipients");
    expect(await fx.db.select().from(campaigns)).toHaveLength(0);
  });

  it("takes exactly 5,000", async () => {
    const many = Array.from({ length: 5000 }, (_, i) => ({ mobile: `010${String(i).padStart(8, "0")}`, name: null }));
    const { id } = await make({ recipients: many });
    const rs = await fx.db.select({ id: campaignRecipients.id }).from(campaignRecipients).where(eq(campaignRecipients.campaignId, id));
    expect(rs).toHaveLength(5000);
  });

  it("refuses an attachment outside the public Blob store, or whose kind doesn't match its type", async () => {
    for (const media of [
      { ...MEDIA, url: "https://evil.example.com/flyer.png" },
      { ...MEDIA, url: "http://abc123.public.blob.vercel-storage.com/campaigns/flyer.png" },
      { ...MEDIA, url: "https://abc123.private.blob.vercel-storage.com/campaigns/flyer.png" },
      { ...MEDIA, kind: "video" },
      { ...MEDIA, kind: "sticker" },
      { ...MEDIA, fileName: "  " },
    ]) {
      // One bad attachment among good ones refuses them all.
      const err = await make({ attachments: [MEDIA, media] }).then(
        () => null,
        (e: unknown) => e as ValidationError,
      );
      expect(err, JSON.stringify(media)).toBeInstanceOf(ValidationError);
      expect(err!.fieldErrors?.attachments?.code).toBe("mediaInvalid");
    }
    expect(await codeOf(make({ attachments: "nope" }))).toBe("invalid");
    // A PDF goes as a file.
    const { id } = await make({
      attachments: [{ ...MEDIA, url: MEDIA.url.replace(".png", ".pdf"), kind: "file", mimetype: "application/pdf", fileName: "a.pdf" }],
    });
    expect((await attachmentsOf(id))[0].kind).toBe("file");
  });

  it("keeps up to 5 attachments in the order given; a sixth is refused (tooManyAttachments)", async () => {
    const five = [1, 2, 3, 4, 5].map((n) => ({ ...MEDIA, url: MEDIA.url.replace(".png", `-${n}.png`), fileName: `f${n}.png` }));
    const { id } = await make({ attachments: five });
    expect((await attachmentsOf(id)).map((a) => [a.position, a.fileName])).toEqual([
      [0, "f1.png"],
      [1, "f2.png"],
      [2, "f3.png"],
      [3, "f4.png"],
      [4, "f5.png"],
    ]);
    const err = await make({ attachments: [...five, MEDIA] }).then(
      () => null,
      (e: unknown) => e as ValidationError,
    );
    expect(err!.fieldErrors?.attachments).toEqual({ code: "tooManyAttachments", params: { max: 5 } });
    expect(await fx.db.select().from(campaigns)).toHaveLength(1);
  });

  it("the database keeps attachments to 5 per campaign, one per position, of a known kind; they go with the campaign", async () => {
    const { id } = await make();
    const add = (position: number, over: Record<string, unknown> = {}) =>
      fx.db.insert(campaignAttachments).values({
        campaignId: id,
        centerId: fx.miamiId,
        position,
        kind: "image",
        url: MEDIA.url,
        mimetype: "image/png",
        fileName: "a.png",
        ...over,
      });
    await add(0);
    await add(4);
    await expect(add(0), "same position").rejects.toThrow();
    await expect(add(5), "position 5").rejects.toThrow();
    await expect(add(-1), "negative").rejects.toThrow();
    await expect(add(1, { kind: "sticker" }), "kind").rejects.toThrow();
    await expect(add(2, { centerId: fx.seoufId }), "another branch").rejects.toThrow();
    await expect(
      fx.db.update(campaignRecipients).set({ partsSent: -1 }).where(eq(campaignRecipients.campaignId, id)),
      "parts_sent",
    ).rejects.toThrow();
    expect(await attachmentsOf(id)).toHaveLength(2);
    await fx.db.delete(campaigns).where(eq(campaigns.id, id));
    expect(await fx.db.select().from(campaignAttachments)).toHaveLength(0);
  });

  it("checks name and message", async () => {
    const err = await make({ name: "  ", message: "x".repeat(4001) }).then(
      () => null,
      (e: unknown) => e as ValidationError,
    );
    expect(err!.fieldErrors).toEqual({ name: { code: "required" }, message: { code: "tooLong", params: { max: 4000 } } });
    expect(await codeOf(make({ message: "   " }))).toBe("invalid");
  });

  it("needs the branch's WhatsApp connection (whatsAppNotConnected)", async () => {
    await fx.db.delete(whatsappConnections);
    expect(await branchHasWhatsApp(fx.db, fx.miamiId)).toBe(false);
    expect(await codeOf(make())).toBe("whatsAppNotConnected");
    expect(await fx.db.select().from(campaigns)).toHaveLength(0);
  });

  it("is not found when the builder's branch isn't the switcher's branch now; nothing is saved", async () => {
    await connect(fx.seoufId);
    await expect(make({ centerId: fx.seoufId })).rejects.toBeInstanceOf(NotFoundError);
    await expect(make({ centerId: undefined })).rejects.toBeInstanceOf(NotFoundError);
    await expect(make({ centerId: "nope" })).rejects.toBeInstanceOf(NotFoundError);
    await expect(make({ centerId: fx.miamiId }, owner, seouf)).rejects.toBeInstanceOf(NotFoundError);
    expect(await fx.db.select().from(campaigns)).toHaveLength(0);
    expect(await logs()).toHaveLength(0);
  });

  it("needs campaigns.add and one branch", async () => {
    await expect(make({}, staffView)).rejects.toBeInstanceOf(ForbiddenError);
    await expect(make({}, staffEdit)).rejects.toBeInstanceOf(ForbiddenError);
    const err = await make({}, owner, all).then(
      () => null,
      (e: unknown) => e as ForbiddenError,
    );
    expect(err).toBeInstanceOf(ForbiddenError);
    expect(err!.payload.code).toBe("chooseBranch");
    // Staff holding the cell may create.
    await expect(make({}, staffAll)).resolves.toMatchObject({ id: expect.any(String) });
    // The owner creates in the branch the switcher is on.
    await connect(fx.seoufId);
    const { id } = await make({}, owner, seouf);
    expect((await fx.db.select().from(campaigns).where(eq(campaigns.id, id)))[0].centerId).toBe(fx.seoufId);
  });
});

describe("reading campaigns", () => {
  it("lists the scope's campaigns newest first, with counts per status", async () => {
    const a = await make({ name: "first" });
    const b = await make({ name: "second" });
    await fx.db.update(campaigns).set({ createdAt: new Date(Date.now() - 60_000) }).where(eq(campaigns.id, a.id));
    await fx.db
      .update(campaignRecipients)
      .set({ status: "sent" })
      .where(and(eq(campaignRecipients.campaignId, b.id), eq(campaignRecipients.mobile, "01012345678")));
    await connect(fx.seoufId);
    await make({ name: "seouf" }, owner, seouf);

    const list = await listCampaigns(fx.db, staffView, miami);
    expect(list.map((c) => c.name)).toEqual(["second", "first"]);
    expect(list[0].counts).toEqual({ pending: 1, sending: 0, queued: 0, sent: 1, unconfirmed: 0, failed: 0, skipped: 0 });
    expect(list[0].total).toBe(2);
    expect((await listCampaigns(fx.db, owner, all)).map((c) => c.name).sort()).toEqual(["first", "second", "seouf"]);
    await expect(listCampaigns(fx.db, await staff("nope", ["students.view"]), miami)).rejects.toBeInstanceOf(ForbiddenError);
  });

  it("gets one campaign with 100 recipients a page, filterable by status; another branch's is not found", async () => {
    const many = Array.from({ length: 150 }, (_, i) => ({ mobile: `010${String(i).padStart(8, "0")}`, name: `n${i}` }));
    const { id } = await make({ recipients: many, attachments: [MEDIA, { ...MEDIA, fileName: "second.png" }] });
    await fx.db
      .update(campaignRecipients)
      .set({ status: "failed", error: "not on WhatsApp" })
      .where(and(eq(campaignRecipients.campaignId, id), eq(campaignRecipients.mobile, "01000000003")));

    const p1 = await getCampaign(fx.db, staffView, miami, id);
    expect(RECIPIENTS_PER_PAGE).toBe(100);
    expect(p1.recipients).toHaveLength(100);
    expect(p1).toMatchObject({ page: 1, pageCount: 2, total: 150, filter: null });
    expect(p1.attachments).toEqual([MEDIA, { ...MEDIA, fileName: "second.png" }]);
    expect(p1.recipients[0].mobile).toBe("01000000000");
    const p2 = await getCampaign(fx.db, staffView, miami, id, { page: 2 });
    expect(p2.recipients).toHaveLength(50);
    // A page past the end shows the last one.
    expect((await getCampaign(fx.db, staffView, miami, id, { page: 9 })).page).toBe(2);
    const failed = await getCampaign(fx.db, staffView, miami, id, { status: "failed" });
    expect(failed.recipients).toEqual([
      expect.objectContaining({ mobile: "01000000003", status: "failed", error: "not on WhatsApp" }),
    ]);
    expect(failed.pageCount).toBe(1);

    await expect(getCampaign(fx.db, owner, seouf, id)).rejects.toBeInstanceOf(NotFoundError);
    await expect(getCampaign(fx.db, staffView, miami, "not-a-uuid")).rejects.toBeInstanceOf(NotFoundError);
    const seoufManager = await makeActor(fx, { role: "manager", center: "seouf", username: "smgr" });
    await expect(getCampaign(fx.db, seoufManager, seouf, id)).rejects.toBeInstanceOf(NotFoundError);
  });
});

describe("the campaign's states", () => {
  it("start: draft → sending, started_at set once, one row, the worker woken after the response", async () => {
    const { id } = await make();
    await startCampaign(fx.db, manager, miami, id);
    const [row] = await fx.db.select().from(campaigns).where(eq(campaigns.id, id));
    expect(row.status).toBe("sending");
    expect(row.startedAt).toBeInstanceOf(Date);
    expect(h.kicks).toEqual([]);
    expect(h.afters).toHaveLength(1);
    await h.afters[0]();
    expect(h.kicks).toEqual([[fx.miamiId, "start"]]);

    // Pause, then resume: started_at keeps its first value.
    await pauseCampaign(fx.db, manager, miami, id);
    expect(await statusOf(id)).toBe("paused");
    await startCampaign(fx.db, manager, miami, id);
    const [again] = await fx.db.select().from(campaigns).where(eq(campaigns.id, id));
    expect(again.status).toBe("sending");
    expect(again.startedAt!.getTime()).toBe(row.startedAt!.getTime());
    expect((await logs()).map((l) => l.action).sort()).toEqual([
      "campaign.create",
      "campaign.pause",
      "campaign.resume",
      "campaign.start",
    ]);
  });

  it("an automatic pause's reason is read back, and resuming or pausing by hand clears it", async () => {
    const { id } = await make();
    const reasonOf = async () => (await getCampaign(fx.db, manager, miami, id)).pausedReason;
    expect(await reasonOf()).toBeNull();
    await fx.db.update(campaigns).set({ status: "paused", pausedReason: "whatsappAuth" }).where(eq(campaigns.id, id));
    expect(await reasonOf()).toBe("whatsappAuth");
    await startCampaign(fx.db, manager, miami, id);
    expect(await reasonOf()).toBeNull();

    // A reason left on a sending campaign (it can't be, but the pause must not keep it).
    await fx.db.update(campaigns).set({ pausedReason: "repeatedRefusals" }).where(eq(campaigns.id, id));
    await pauseCampaign(fx.db, manager, miami, id);
    expect(await statusOf(id)).toBe("paused");
    expect(await reasonOf()).toBeNull();
  });

  it("the database refuses an unknown pause reason", async () => {
    const { id } = await make();
    await expect(
      fx.db.update(campaigns).set({ pausedReason: "tired" as "whatsappAuth" }).where(eq(campaigns.id, id)),
    ).rejects.toThrow();
  });

  it("start from sending, done or cancelled is campaignState", async () => {
    const { id } = await make();
    for (const s of ["sending", "done", "cancelled"] as const) {
      await setStatus(id, s);
      expect(await codeOf(startCampaign(fx.db, manager, miami, id)), s).toBe("campaignState");
    }
    expect(h.afters).toHaveLength(0);
  });

  it("start needs add for a draft and edit to resume; the connection must still be there", async () => {
    const { id } = await make();
    await expect(startCampaign(fx.db, staffEdit, miami, id)).rejects.toBeInstanceOf(ForbiddenError);
    await expect(startCampaign(fx.db, staffView, miami, id)).rejects.toBeInstanceOf(ForbiddenError);
    const adder = await staff("adder", ["campaigns.view", "campaigns.add"]);
    await setStatus(id, "paused");
    await expect(startCampaign(fx.db, adder, miami, id)).rejects.toBeInstanceOf(ForbiddenError);
    await startCampaign(fx.db, staffEdit, miami, id);
    expect(await statusOf(id)).toBe("sending");

    const other = await make();
    await fx.db.delete(whatsappConnections);
    expect(await codeOf(startCampaign(fx.db, adder, miami, other.id))).toBe("whatsAppNotConnected");
    expect(await statusOf(other.id)).toBe("draft");
  });

  it("pause only while sending; needs edit", async () => {
    const { id } = await make();
    expect(await codeOf(pauseCampaign(fx.db, manager, miami, id))).toBe("campaignState");
    await setStatus(id, "sending");
    const adder = await staff("adder2", ["campaigns.view", "campaigns.add"]);
    await expect(pauseCampaign(fx.db, adder, miami, id)).rejects.toBeInstanceOf(ForbiddenError);
    await pauseCampaign(fx.db, staffEdit, miami, id);
    expect(await statusOf(id)).toBe("paused");
  });

  it("cancel marks the waiting recipients skipped and keeps the others; done can't be cancelled", async () => {
    const { id } = await make({
      recipients: [{ mobile: "01012345678" }, { mobile: "01112345678" }, { mobile: "01212345678" }],
    });
    await setStatus(id, "sending");
    await fx.db
      .update(campaignRecipients)
      .set({ status: "queued", queuedUuid: "q-1" })
      .where(and(eq(campaignRecipients.campaignId, id), eq(campaignRecipients.mobile, "01012345678")));
    await fx.db
      .update(campaignRecipients)
      .set({ status: "sent" })
      .where(and(eq(campaignRecipients.campaignId, id), eq(campaignRecipients.mobile, "01112345678")));
    await cancelCampaign(fx.db, staffEdit, miami, id);
    const [row] = await fx.db.select().from(campaigns).where(eq(campaigns.id, id));
    expect(row.status).toBe("cancelled");
    expect(row.finishedAt).toBeInstanceOf(Date);
    const rs = await fx.db
      .select({ mobile: campaignRecipients.mobile, status: campaignRecipients.status })
      .from(campaignRecipients)
      .where(eq(campaignRecipients.campaignId, id));
    expect(Object.fromEntries(rs.map((r) => [r.mobile, r.status]))).toEqual({
      "01012345678": "queued",
      "01112345678": "sent",
      "01212345678": "skipped",
    });
    const log = (await logs()).find((l) => l.action === "campaign.cancel");
    expect(log?.details).toEqual({ name: "عروض الترم", skipped: 1, cutShort: 0 });

    expect(await codeOf(cancelCampaign(fx.db, staffEdit, miami, id))).toBe("campaignState");
    const done = await make();
    await setStatus(done.id, "done");
    expect(await codeOf(cancelCampaign(fx.db, staffEdit, miami, done.id))).toBe("campaignState");
    await expect(cancelCampaign(fx.db, staffView, miami, done.id)).rejects.toBeInstanceOf(ForbiddenError);
  });

  it("cancel fails a number left mid-way (some of its messages went), saying how far it got; the rest are skipped", async () => {
    const { id } = await make({
      attachments: [MEDIA, { ...MEDIA, fileName: "b.png" }, { ...MEDIA, fileName: "c.png" }],
      recipients: [
        { mobile: "01012345678", name: null },
        { mobile: "01112345678", name: null },
        { mobile: "01212345678", name: null },
      ],
    });
    await setStatus(id, "paused");
    // The first went whole; the second was put back in line after 2 of its 3 messages.
    await fx.db
      .update(campaignRecipients)
      .set({ status: "queued", partsSent: 3 })
      .where(and(eq(campaignRecipients.campaignId, id), eq(campaignRecipients.mobile, "01012345678")));
    await fx.db
      .update(campaignRecipients)
      .set({ partsSent: 2 })
      .where(and(eq(campaignRecipients.campaignId, id), eq(campaignRecipients.mobile, "01112345678")));
    await cancelCampaign(fx.db, manager, miami, id);
    const rs = await fx.db
      .select({ mobile: campaignRecipients.mobile, status: campaignRecipients.status, error: campaignRecipients.error })
      .from(campaignRecipients)
      .where(eq(campaignRecipients.campaignId, id))
      .orderBy(campaignRecipients.position);
    expect(rs).toEqual([
      { mobile: "01012345678", status: "queued", error: null },
      { mobile: "01112345678", status: "failed", error: "cancelled after 2 of 3 messages" },
      { mobile: "01212345678", status: "skipped", error: null },
    ]);
    const log = (await logs()).find((l) => l.action === "campaign.cancel");
    expect(log?.details).toMatchObject({ skipped: 1, cutShort: 1 });
  });

  it("delete: a draft, done or cancelled campaign with its recipients; never one that is sending or paused", async () => {
    const deleter = await staff("deleter", ["campaigns.view", "campaigns.delete"]);
    for (const s of ["draft", "done", "cancelled"] as const) {
      const { id } = await make();
      await setStatus(id, s);
      await deleteCampaign(fx.db, deleter, miami, id);
      expect(await statusOf(id), s).toBeUndefined();
      expect(await fx.db.select().from(campaignRecipients).where(eq(campaignRecipients.campaignId, id))).toHaveLength(0);
    }
    for (const s of ["sending", "paused"] as const) {
      const { id } = await make();
      await setStatus(id, s);
      expect(await codeOf(deleteCampaign(fx.db, deleter, miami, id)), s).toBe("campaignState");
      expect(await statusOf(id)).toBe(s);
    }
    const { id } = await make();
    await expect(deleteCampaign(fx.db, staffEdit, miami, id)).rejects.toBeInstanceOf(ForbiddenError);
    expect((await logs()).filter((l) => l.action === "campaign.delete")).toHaveLength(3);
  });

  it("delete: never a done campaign whose messages WhatsApp is still sending; once they have their result it may go", async () => {
    const deleter = await staff("deleter2", ["campaigns.view", "campaigns.delete"]);
    const { id } = await make();
    await setStatus(id, "done");
    const [one] = await fx.db.select().from(campaignRecipients).where(eq(campaignRecipients.campaignId, id)).limit(1);
    await fx.db.update(campaignRecipients).set({ status: "queued", queuedAt: new Date() }).where(eq(campaignRecipients.id, one.id));
    expect(await codeOf(deleteCampaign(fx.db, deleter, miami, id))).toBe("campaignStillSending");
    expect(await statusOf(id)).toBe("done");
    await fx.db.update(campaignRecipients).set({ status: "sent" }).where(eq(campaignRecipients.id, one.id));
    await deleteCampaign(fx.db, deleter, miami, id);
    expect(await statusOf(id)).toBeUndefined();
  });

  it("every write on another branch's campaign is not found", async () => {
    const { id } = await make();
    const seoufManager = await makeActor(fx, { role: "manager", center: "seouf", username: "smgr2" });
    for (const fn of [startCampaign, pauseCampaign, cancelCampaign, deleteCampaign, nudgeCampaign]) {
      await expect(fn(fx.db, seoufManager, seouf, id), fn.name).rejects.toBeInstanceOf(NotFoundError);
      await expect(fn(fx.db, owner, seouf, id), fn.name).rejects.toBeInstanceOf(NotFoundError);
    }
    expect(await statusOf(id)).toBe("draft");
    // The owner on "all branches" reaches it.
    await startCampaign(fx.db, owner, all, id);
    expect(await statusOf(id)).toBe("sending");
  });

  it("one activity row per write, entity campaign", async () => {
    const { id } = await make();
    await startCampaign(fx.db, manager, miami, id);
    await pauseCampaign(fx.db, manager, miami, id);
    await cancelCampaign(fx.db, manager, miami, id);
    await deleteCampaign(fx.db, manager, miami, id);
    const log = await logs();
    expect(log.map((l) => l.action).sort()).toEqual([
      "campaign.cancel",
      "campaign.create",
      "campaign.delete",
      "campaign.pause",
      "campaign.start",
    ]);
    for (const l of log) expect(l).toMatchObject({ entity: "campaign", entityId: id, centerId: fx.miamiId, userId: manager.userId });
  });

  it("the list wakes each branch that is sending, once", async () => {
    const [a, b] = [await make(), await make()];
    nudgeSending(await listCampaigns(fx.db, staffView, miami));
    expect(h.afters).toHaveLength(0);
    for (const { id } of [a, b]) await setStatus(id, "sending");
    nudgeSending(await listCampaigns(fx.db, staffView, miami));
    expect(h.afters).toHaveLength(1);
    await h.afters[0]();
    expect(h.kicks).toEqual([[fx.miamiId, "nudge"]]);
  });

  it("the nudge also wakes the worker for a finished campaign whose results are still to come", async () => {
    const { id } = await make();
    await setStatus(id, "done");
    await nudgeCampaign(fx.db, staffView, miami, id);
    expect(h.afters).toHaveLength(0);
    await fx.db.update(campaignRecipients).set({ status: "queued", queuedAt: new Date() }).where(eq(campaignRecipients.campaignId, id));
    await nudgeCampaign(fx.db, staffView, miami, id);
    expect(h.afters).toHaveLength(1);
  });

  it("the nudge wakes the worker only while sending", async () => {
    const { id } = await make();
    await nudgeCampaign(fx.db, staffView, miami, id);
    expect(h.afters).toHaveLength(0);
    await setStatus(id, "sending");
    await nudgeCampaign(fx.db, staffView, miami, id);
    expect(h.afters).toHaveLength(1);
    await h.afters[0]();
    expect(h.kicks).toEqual([[fx.miamiId, "nudge"]]);
    expect(await logs()).toHaveLength(1); // only the create: the nudge writes nothing
  });
});

describe("resendFailed", () => {
  const PHONES = ["01000000001", "01000000002", "01000000003", "01000000004", "01000000005", "01000000006"];
  type Row = Partial<typeof campaignRecipients.$inferInsert>;
  const TWO = [MEDIA, { ...MEDIA, url: MEDIA.url.replace("flyer", "second") }];

  /** A campaign whose numbers are in the given states, as a finished send leaves them. */
  async function sentCampaign(rows: Row[], over: Record<string, unknown> = {}) {
    const { id } = await make({ recipients: rows.map((_, i) => ({ mobile: PHONES[i], name: null })), ...over });
    await fx.db
      .update(campaigns)
      .set({ status: "done", startedAt: new Date("2026-12-16T10:00:00Z"), finishedAt: new Date("2026-12-16T12:00:00Z") })
      .where(eq(campaigns.id, id));
    for (const [i, row] of rows.entries()) {
      await fx.db
        .update(campaignRecipients)
        .set({ queuedAt: new Date("2026-12-16T10:05:00Z"), queuedUuid: `q-${i}`, attempts: 1, ...row })
        .where(and(eq(campaignRecipients.campaignId, id), eq(campaignRecipients.mobile, PHONES[i])));
    }
    h.kicks.length = 0;
    h.afters.length = 0;
    return id;
  }
  const rowsOf = async (id: string) =>
    fx.db.select().from(campaignRecipients).where(eq(campaignRecipients.campaignId, id)).orderBy(campaignRecipients.position);
  const failed = (error: string, over: Row = {}): Row => ({ status: "failed", error, partsSent: 1, ...over });

  it("puts the refused numbers back in line and sends again; the others are left alone", async () => {
    const id = await sentCampaign([
      { status: "sent", partsSent: 1, sentAt: new Date("2026-12-16T10:06:00Z") },
      failed("number does not exist", { lastCheckedAt: new Date("2026-12-16T10:07:00Z") }),
      failed(NO_RESULT),
      failed(unsureError("timed out", 0, 1), { partsSent: 0 }),
      failed(interruptedError(0, 1), { partsSent: 0 }),
    ]);
    expect(await resendFailed(fx.db, manager, miami, id, { unclear: false })).toEqual({ count: 1 });

    const rows = await rowsOf(id);
    expect(rows.map((r) => r.status)).toEqual(["sent", "pending", "failed", "failed", "failed"]);
    // As if it had never been handed over: all its messages go again. The tries are still counted.
    expect(rows[1]).toMatchObject({
      error: null, queuedUuid: null, queuedAt: null, sentAt: null, lastCheckedAt: null, partsSent: 0, attempts: 1,
    });
    const [c] = await fx.db.select().from(campaigns).where(eq(campaigns.id, id));
    expect(c).toMatchObject({ status: "sending", finishedAt: null, pausedReason: null });
    expect(c.startedAt).toEqual(new Date("2026-12-16T10:00:00Z"));
    await h.afters[0]();
    expect(h.kicks).toEqual([[fx.miamiId, "start"]]);
    expect((await logs()).find((l) => l.action === "campaign.resend")?.details).toMatchObject({ numbers: 1, unclear: false });
  });

  it("sends to the numbers with no clear answer only when asked, and then only to them", async () => {
    const id = await sentCampaign([
      failed("number does not exist"),
      failed(NO_RESULT),
      failed(unsureError("timed out", 0, 1), { partsSent: 0 }),
      failed(interruptedError(0, 1), { partsSent: 0 }),
    ]);
    expect(await resendFailed(fx.db, manager, miami, id, { unclear: true, expected: 3 })).toEqual({ count: 3 });
    expect((await rowsOf(id)).map((r) => r.status)).toEqual(["failed", "pending", "pending", "pending"]);
  });

  it("a number stopped between its messages carries on from the one that failed", async () => {
    const id = await sentCampaign([failed(refusedError("too big", 1, 2), { partsSent: 1 })], { attachments: TWO });
    await resendFailed(fx.db, manager, miami, id, { unclear: false });
    expect((await rowsOf(id)).map((r) => [r.status, r.partsSent])).toEqual([["pending", 1]]);
  });

  it("a number handed all its messages whose last one failed may have the earlier ones: only when asked, all again", async () => {
    const id = await sentCampaign(
      [failed("file could not be fetched", { partsSent: 2 }), failed("too big", { partsSent: 0 })],
      { attachments: TWO },
    );
    expect((await getCampaign(fx.db, manager, miami, id)).failedUnclear).toBe(1);
    await resendFailed(fx.db, manager, miami, id, { unclear: false });
    expect((await rowsOf(id)).map((r) => [r.status, r.partsSent])).toEqual([["failed", 2], ["pending", 0]]);
    await resendFailed(fx.db, manager, miami, id, { unclear: true, expected: 1 });
    expect((await rowsOf(id)).map((r) => [r.status, r.partsSent])).toEqual([["pending", 0], ["pending", 0]]);
  });

  it("an accepted message whose reply had no id may have arrived too", async () => {
    const id = await sentCampaign([failed("no queued request id in the reply", { partsSent: 0 })]);
    expect((await getCampaign(fx.db, manager, miami, id)).failedUnclear).toBe(1);
  });

  it("counts the failed numbers with no clear answer, for the question on the page", async () => {
    const id = await sentCampaign([failed("number does not exist"), failed(NO_RESULT), failed(interruptedError(0, 1)), { status: "sent" }]);
    const c = await getCampaign(fx.db, manager, miami, id);
    expect(c.counts).toMatchObject({ failed: 1, unconfirmed: 2, sent: 1 });
    expect(c.failedUnclear).toBe(2);
  });

  it("more numbers may have got it than the person was shown: refused, and nobody is sent to", async () => {
    const id = await sentCampaign([failed(NO_RESULT), failed(NO_RESULT), failed(NO_RESULT)]);
    expect(await codeOf(resendFailed(fx.db, manager, miami, id, { unclear: true, expected: 2 }))).toBe("resendChanged");
    expect((await rowsOf(id)).map((r) => r.status)).toEqual(["failed", "failed", "failed"]);
    expect(await statusOf(id)).toBe("done");
    expect(h.afters).toEqual([]);
  });

  it("a message with no result may still go out for a day: it can't be sent again before that", async () => {
    const hoursAgo = (n: number) => new Date(Date.now() - n * 60 * 60 * 1000);
    const id = await sentCampaign([
      failed(`${NO_RESULT} (Instance is offline)`, { queuedAt: hoursAgo(23) }),
      failed(NO_RESULT, { queuedAt: hoursAgo(25) }),
      failed("number does not exist", { queuedAt: hoursAgo(1) }),
    ]);
    const c = await getCampaign(fx.db, manager, miami, id);
    expect(c).toMatchObject({ failedUnclear: 2, unclearTooSoon: 1 });
    expect(await resendFailed(fx.db, manager, miami, id, { unclear: true, expected: 1 })).toEqual({ count: 1 });
    expect((await rowsOf(id)).map((r) => r.status)).toEqual(["failed", "pending", "failed"]);
    expect(await resendFailed(fx.db, manager, miami, id, { unclear: false })).toEqual({ count: 1 });
    expect((await rowsOf(id)).map((r) => r.status)).toEqual(["failed", "pending", "pending"]);
  });

  it("shows those that may have arrived as unconfirmed, apart from the refused: counts, rows and filter", async () => {
    const id = await sentCampaign([
      failed("number does not exist"),
      failed(`${NO_RESULT} (Instance is offline)`),
      failed(interruptedError(0, 1)),
      { status: "sent" },
    ]);
    const c = await getCampaign(fx.db, manager, miami, id);
    expect(c.total).toBe(4);
    expect(c.recipients.map((r) => r.status)).toEqual(["failed", "unconfirmed", "unconfirmed", "sent"]);
    const only = async (status: "failed" | "unconfirmed") =>
      (await getCampaign(fx.db, manager, miami, id, { status })).recipients.map((r) => r.mobile);
    expect(await only("failed")).toEqual([PHONES[0]]);
    expect(await only("unconfirmed")).toEqual([PHONES[1], PHONES[2]]);
    const [inList] = await listCampaigns(fx.db, manager, miami);
    expect(inList.counts).toMatchObject({ failed: 1, unconfirmed: 2, sent: 1 });
  });

  it("a number refused after it was handed all its messages is still shown as failed", async () => {
    const id = await sentCampaign([failed("could not resolve this recipient", { partsSent: 2 })], { attachments: TWO });
    const c = await getCampaign(fx.db, manager, miami, id);
    expect(c.counts).toMatchObject({ failed: 1, unconfirmed: 0 });
    expect(c.failedUnclear).toBe(1);
  });

  it("works while sending and while paused (it carries on); never on a draft or a cancelled campaign", async () => {
    for (const s of ["sending", "paused"] as const) {
      const id = await sentCampaign([failed("no")]);
      await fx.db.update(campaigns).set({ status: s, finishedAt: null }).where(eq(campaigns.id, id));
      await resendFailed(fx.db, manager, miami, id, { unclear: false });
      expect(await statusOf(id), s).toBe("sending");
    }
    for (const s of ["draft", "cancelled"] as const) {
      const id = await sentCampaign([failed("no")]);
      await setStatus(id, s);
      expect(await codeOf(resendFailed(fx.db, manager, miami, id, { unclear: true, expected: 1 })), s).toBe("campaignState");
    }
  });

  it("with nothing to send again, changes nothing: a second click sends nobody twice", async () => {
    const id = await sentCampaign([failed(NO_RESULT), { status: "sent" }]);
    expect(await codeOf(resendFailed(fx.db, manager, miami, id, { unclear: false }))).toBe("nothingToResend");
    expect(await statusOf(id)).toBe("done");
    expect(h.afters).toEqual([]);
    await resendFailed(fx.db, manager, miami, id, { unclear: true, expected: 1 });
    expect(await codeOf(resendFailed(fx.db, manager, miami, id, { unclear: true, expected: 1 }))).toBe("nothingToResend");
  });

  it("is refused once the campaign's files are deleted", async () => {
    const id = await sentCampaign([failed("no")], { attachments: [MEDIA] });
    await fx.db.update(campaignAttachments).set({ url: "" }).where(eq(campaignAttachments.campaignId, id));
    expect(await codeOf(resendFailed(fx.db, manager, miami, id, { unclear: false }))).toBe("campaignFilesGone");
    expect((await rowsOf(id))[0].status).toBe("failed");
  });

  it("needs edit, the branch and its WhatsApp connection", async () => {
    const id = await sentCampaign([failed("no")]);
    await expect(resendFailed(fx.db, staffView, miami, id, { unclear: false })).rejects.toBeInstanceOf(ForbiddenError);
    await expect(resendFailed(fx.db, owner, seouf, id, { unclear: false })).rejects.toBeInstanceOf(NotFoundError);
    await fx.db.delete(whatsappConnections);
    expect(await codeOf(resendFailed(fx.db, manager, miami, id, { unclear: false }))).toBe("whatsAppNotConnected");
    expect((await rowsOf(id))[0].status).toBe("failed");
  });
});

describe("sendTestMessage", () => {
  type Call = { url: string; init: RequestInit };
  const fakeFetch = (status: number, body: unknown) => {
    const calls: Call[] = [];
    const fn = (async (url: RequestInfo | URL, init?: RequestInit) => {
      calls.push({ url: String(url), init: init ?? {} });
      return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
    }) as typeof fetch;
    return { fn, calls };
  };
  const ok = () => fakeFetch(201, { queued: true, queued_request_uuid: "q-test" });

  it("posts the message personalized with «تجربة» to the number's chat", async () => {
    const { fn, calls } = ok();
    await sendTestMessage(
      fx.db,
      manager,
      miami,
      { centerId: fx.miamiId, mobile: "1012345678", message: `أهلاً ${NAME_TOKENS.ar}، عندنا عرض`, attachments: [] },
      { fetch: fn },
    );
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe(`${HYPERSENDER_BASE}/${INSTANCE}/send-text-safe`);
    expect(JSON.parse(String(calls[0].init.body))).toEqual({ chatId: "201012345678@c.us", text: "أهلاً تجربة، عندنا عرض" });
    const log = await logs();
    expect(log).toHaveLength(1);
    expect(log[0]).toMatchObject({ action: "campaign.test", entity: "campaign" });
    expect(JSON.stringify(log[0].details)).not.toContain(TOKEN);
  });

  it("sends to a number from another country written with its code", async () => {
    const { fn, calls } = ok();
    await sendTestMessage(
      fx.db,
      manager,
      miami,
      { centerId: fx.miamiId, mobile: "00966 50 123 4567", message: "Hi", attachments: [] },
      { fetch: fn },
    );
    expect(JSON.parse(String(calls[0].init.body))).toEqual({ chatId: "966501234567@c.us", text: "Hi" });
  });

  it("a foreign number without its code asks for the code; a bad one with a code is invalid there", async () => {
    const { fn, calls } = ok();
    const fieldOf = (mobile: string) =>
      sendTestMessage(fx.db, manager, miami, { centerId: fx.miamiId, mobile, message: "Hi", attachments: [] }, { fetch: fn }).then(
        () => null,
        (e: unknown) => (e as ValidationError).fieldErrors,
      );
    expect(await fieldOf("966501234567")).toEqual({ mobile: { code: "needsCountryCode" } });
    expect(await fieldOf("+9665012")).toEqual({ mobile: { code: "invalidInternationalPhone" } });
    expect(calls).toHaveLength(0);
  });

  it("sends the attachment with the message as its caption", async () => {
    const { fn, calls } = ok();
    await sendTestMessage(
      fx.db,
      manager,
      miami,
      { centerId: fx.miamiId, mobile: "01012345678", message: "Hi {name}", attachments: [MEDIA] },
      { fetch: fn },
    );
    expect(calls[0].url).toBe(`${HYPERSENDER_BASE}/${INSTANCE}/send-image`);
    expect(JSON.parse(String(calls[0].init.body))).toEqual({
      chatId: "201012345678@c.us",
      url: MEDIA.url,
      mimetype: "image/png",
      fileName: "flyer.png",
      caption: "Hi تجربة",
    });
  });

  it("sends every part: the first attachment with the message as caption, then the others; each counts toward the pace", async () => {
    const { fn, calls } = ok();
    const PDF = { url: MEDIA.url.replace(".png", ".pdf"), kind: "file", mimetype: "application/pdf", fileName: "a.pdf" };
    await sendTestMessage(
      fx.db,
      manager,
      miami,
      { centerId: fx.miamiId, mobile: "01012345678", message: "Hi {name}", attachments: [MEDIA, PDF] },
      { fetch: fn },
    );
    expect(calls.map((c) => c.url.split("/").pop())).toEqual(["send-image", "send-file"]);
    expect(JSON.parse(String(calls[0].init.body))).toMatchObject({ chatId: "201012345678@c.us", caption: "Hi تجربة" });
    expect(JSON.parse(String(calls[1].init.body))).toEqual({
      chatId: "201012345678@c.us",
      url: PDF.url,
      mimetype: "application/pdf",
      fileName: "a.pdf",
    });
    expect(await fx.db.select().from(campaignSends).where(eq(campaignSends.centerId, fx.miamiId))).toHaveLength(2);
    expect(await logs()).toHaveLength(1);
  });

  it("a test whose parts don't fit in this minute's pace is tooManyTests; an empty minute always takes one", async () => {
    await fx.db.update(whatsappConnections).set({ perMinute: 2 }).where(eq(whatsappConnections.centerId, fx.miamiId));
    const { fn, calls } = ok();
    const send = (n: number) =>
      sendTestMessage(
        fx.db,
        manager,
        miami,
        { centerId: fx.miamiId, mobile: "01012345678", message: "Hi", attachments: Array.from({ length: n }, () => MEDIA) },
        { fetch: fn },
      );
    await send(3); // 3 parts, more than the pace, but nothing else this minute
    expect(calls).toHaveLength(3);
    await fx.db.delete(campaignSends);
    await send(1);
    expect(await codeOf(send(2))).toBe("tooManyTests"); // 1 + 2 > 2
    expect(calls).toHaveLength(4);
  });

  it("a refused send is whatsAppSendFailed with Hypersender's message, never the token", async () => {
    const { fn } = fakeFetch(422, { message: `Number not on WhatsApp (${TOKEN})` });
    const err = await sendTestMessage(
      fx.db,
      manager,
      miami,
      { centerId: fx.miamiId, mobile: "01012345678", message: "Hi", attachments: [] },
      { fetch: fn },
    ).then(
      () => null,
      (e: unknown) => e as ValidationError,
    );
    expect(err).toBeInstanceOf(ValidationError);
    expect(err!.payload.code).toBe("whatsAppSendFailed");
    expect(String(err!.payload.params?.message)).toContain("Number not on WhatsApp");
    expect(JSON.stringify(err!.payload)).not.toContain(TOKEN);
    expect(await logs()).toHaveLength(0);
  });

  it("refuses with tooManyTests once the branch's tests and queued messages fill this minute's pace", async () => {
    await fx.db.update(whatsappConnections).set({ perMinute: 2 }).where(eq(whatsappConnections.centerId, fx.miamiId));
    const { fn, calls } = ok();
    const send = () =>
      sendTestMessage(fx.db, manager, miami, { centerId: fx.miamiId, mobile: "01012345678", message: "Hi", attachments: [] }, { fetch: fn });
    await send();
    await send();
    expect(await codeOf(send())).toBe("tooManyTests");
    expect(calls).toHaveLength(2);

    // Older than a minute: no longer counted.
    await fx.db.update(campaignSends).set({ sentAt: sql`now() - interval '61 seconds'` });
    await send();
    expect(calls).toHaveLength(3);

    // A campaign message handed to WhatsApp this minute counts too.
    await fx.db.insert(campaignSends).values({ centerId: fx.miamiId, sentAt: new Date() });
    expect(await codeOf(send())).toBe("tooManyTests");
    expect(calls).toHaveLength(3);
  });

  it("checks the number, the permission, the branch and the connection, and sends nothing then", async () => {
    const { fn, calls } = ok();
    const send = (actor: Actor, scope: CenterScope, over: Record<string, unknown> = {}) =>
      sendTestMessage(fx.db, actor, scope, { centerId: fx.miamiId, mobile: "01012345678", message: "Hi", attachments: [], ...over }, { fetch: fn });

    const bad = await send(manager, miami, { mobile: "0223456789" }).then(
      () => null,
      (e: unknown) => e as ValidationError,
    );
    expect(bad!.fieldErrors).toEqual({ mobile: { code: "invalidPhone" } });
    await expect(send(staffEdit, miami)).rejects.toBeInstanceOf(ForbiddenError);
    await expect(send(owner, all)).rejects.toBeInstanceOf(ForbiddenError);
    await expect(send(owner, seouf)).rejects.toBeInstanceOf(NotFoundError);
    expect(await codeOf(send(manager, miami, { attachments: [{ ...MEDIA, url: "https://x.example.com/a.png" }] }))).toBe("invalid");
    const six = Array.from({ length: 6 }, () => MEDIA);
    expect((await send(manager, miami, { attachments: six }).then(() => null, (e: unknown) => e as ValidationError))!.fieldErrors).toEqual({
      attachments: { code: "tooManyAttachments", params: { max: 5 } },
    });
    await fx.db.delete(whatsappConnections);
    expect(await codeOf(send(manager, miami))).toBe("whatsAppNotConnected");
    expect(calls).toHaveLength(0);
  });
});
