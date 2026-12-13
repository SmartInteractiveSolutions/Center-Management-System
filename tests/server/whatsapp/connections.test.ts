import { eq } from "drizzle-orm";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { activityLog, centers, whatsappConnections } from "@/db/schema";
import { ForbiddenError, NotFoundError, ValidationError } from "@/lib/errors";
import { PERMISSIONS } from "@/lib/permissions";
import type { Actor } from "@/server/actor";
import { openSecret } from "@/server/crypto/secret-box";
import type { CenterScope } from "@/server/scope";
import {
  deleteWhatsAppConnection,
  getWhatsAppConnection,
  listWhatsAppConnections,
  loadSender,
  saveWhatsAppConnection,
  testWhatsAppConnection,
} from "@/server/whatsapp/connections";
import { HYPERSENDER_BASE } from "@/server/whatsapp/hypersender";
import { createFixture, makeActor, type Fixture } from "../../helpers/fixtures";
import { testScope } from "../../helpers/scope";

// The services are server-only; the test imports them directly.
vi.mock("server-only", () => ({}));

const INSTANCE = "9f1c2b3a-4d5e-4f60-8a7b-1c2d3e4f5a6b";
const OTHER_INSTANCE = "0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";
const TOKEN = "fake-token-first-0001";
const TOKEN2 = "fake-token-second-0002";

let fx: Fixture;
let owner: Actor;
let manager: Actor;
let miami: CenterScope;
let seouf: CenterScope;

beforeAll(async () => {
  fx = await createFixture();
  owner = await makeActor(fx, { role: "owner", username: "owner1" });
  manager = await makeActor(fx, { role: "manager", center: "miami", username: "mgr1" });
  miami = await testScope(fx, fx.miamiId);
  seouf = await testScope(fx, fx.seoufId);
});

beforeEach(async () => {
  await fx.db.delete(whatsappConnections);
  await fx.db.delete(activityLog).where(eq(activityLog.entity, "whatsapp_connection"));
});

const stored = async (centerId: string) =>
  (await fx.db.select().from(whatsappConnections).where(eq(whatsappConnections.centerId, centerId)))[0];

const logs = () => fx.db.select().from(activityLog).where(eq(activityLog.entity, "whatsapp_connection"));

async function fieldErrors(p: Promise<unknown>) {
  const err = await p.then(
    () => null,
    (e: unknown) => e,
  );
  expect(err).toBeInstanceOf(ValidationError);
  return (err as ValidationError).fieldErrors ?? {};
}

describe("whatsapp connections", () => {
  it("save then get returns { instanceId, perMinute: 10, hasToken: true } and stores the token sealed", async () => {
    await saveWhatsAppConnection(fx.db, owner, miami, {
      centerId: fx.miamiId,
      instanceId: ` ${INSTANCE} `,
      token: TOKEN,
      perMinute: "10",
    });
    const got = await getWhatsAppConnection(fx.db, owner, miami, fx.miamiId);
    expect(got).toEqual({ instanceId: INSTANCE, perMinute: 10, hasToken: true });
    expect(Object.keys(got!).sort()).toEqual(["hasToken", "instanceId", "perMinute"]);
    expect(JSON.stringify(got)).not.toContain(TOKEN);

    const row = await stored(fx.miamiId);
    expect(row.tokenCipher).not.toBe(TOKEN);
    expect(row.tokenCipher).not.toContain(TOKEN);
    expect(openSecret(row.tokenCipher)).toBe(TOKEN);
    expect(await getWhatsAppConnection(fx.db, owner, seouf, fx.seoufId)).toBeNull();
  });

  it("a second save with a blank token keeps the old one; a new token replaces it", async () => {
    await saveWhatsAppConnection(fx.db, owner, miami, {
      centerId: fx.miamiId,
      instanceId: INSTANCE,
      token: TOKEN,
      perMinute: 10,
    });
    await saveWhatsAppConnection(fx.db, owner, miami, {
      centerId: fx.miamiId,
      instanceId: OTHER_INSTANCE,
      token: "   ",
      perMinute: "٢٠",
    });
    let row = await stored(fx.miamiId);
    expect(openSecret(row.tokenCipher)).toBe(TOKEN);
    expect(row.instanceId).toBe(OTHER_INSTANCE);
    expect(row.perMinute).toBe(20);

    await saveWhatsAppConnection(fx.db, owner, miami, {
      centerId: fx.miamiId,
      instanceId: OTHER_INSTANCE,
      perMinute: 20,
    });
    expect(openSecret((await stored(fx.miamiId)).tokenCipher)).toBe(TOKEN);

    await saveWhatsAppConnection(fx.db, owner, miami, {
      centerId: fx.miamiId,
      instanceId: OTHER_INSTANCE,
      token: TOKEN2,
      perMinute: 20,
    });
    row = await stored(fx.miamiId);
    expect(openSecret(row.tokenCipher)).toBe(TOKEN2);
  });

  it("the token is required on the first save", async () => {
    const errs = await fieldErrors(
      saveWhatsAppConnection(fx.db, owner, miami, { centerId: fx.miamiId, instanceId: INSTANCE, token: "", perMinute: 10 }),
    );
    expect(errs.token).toEqual({ code: "required" });
    expect(await stored(fx.miamiId)).toBeUndefined();
    expect(await logs()).toHaveLength(0);
  });

  it("a non-UUID instance and a pace of 0 or 101 are refused", async () => {
    const save = (instanceId: unknown, perMinute: unknown) =>
      saveWhatsAppConnection(fx.db, owner, miami, { centerId: fx.miamiId, instanceId, token: TOKEN, perMinute });
    expect((await fieldErrors(save("not-a-uuid", 10))).instanceId).toEqual({ code: "instanceIdFormat" });
    expect((await fieldErrors(save("", 10))).instanceId).toEqual({ code: "required" });
    expect((await fieldErrors(save(INSTANCE, 0))).perMinute).toEqual({ code: "perMinuteRange" });
    expect((await fieldErrors(save(INSTANCE, "101"))).perMinute).toEqual({ code: "perMinuteRange" });
    expect((await fieldErrors(save(INSTANCE, "2.5"))).perMinute).toEqual({ code: "invalidNumber" });
    expect((await fieldErrors(save(INSTANCE, "abc"))).perMinute).toEqual({ code: "invalidNumber" });
    expect(await stored(fx.miamiId)).toBeUndefined();
    await save(INSTANCE, 1);
    await save(INSTANCE, 100);
    expect((await stored(fx.miamiId)).perMinute).toBe(100);
  });

  it("a staff user, whatever they were granted, is refused everything", async () => {
    const staff = await makeActor(fx, {
      role: "staff",
      center: "miami",
      username: "staffall",
      permissions: [...PERMISSIONS],
    });
    await saveWhatsAppConnection(fx.db, owner, miami, {
      centerId: fx.miamiId,
      instanceId: INSTANCE,
      token: TOKEN,
      perMinute: 10,
    });
    const input = { centerId: fx.miamiId, instanceId: INSTANCE, token: TOKEN2, perMinute: 10 };
    await expect(saveWhatsAppConnection(fx.db, staff, miami, input)).rejects.toBeInstanceOf(ForbiddenError);
    await expect(getWhatsAppConnection(fx.db, staff, miami, fx.miamiId)).rejects.toBeInstanceOf(ForbiddenError);
    await expect(deleteWhatsAppConnection(fx.db, staff, miami, fx.miamiId)).rejects.toBeInstanceOf(ForbiddenError);
    await expect(testWhatsAppConnection(fx.db, staff, miami, fx.miamiId)).rejects.toBeInstanceOf(ForbiddenError);
    expect(openSecret((await stored(fx.miamiId)).tokenCipher)).toBe(TOKEN);
  });

  it("a manager is refused everything, on their own branch and on others", async () => {
    await saveWhatsAppConnection(fx.db, owner, miami, {
      centerId: fx.miamiId,
      instanceId: INSTANCE,
      token: TOKEN,
      perMinute: 10,
    });
    await saveWhatsAppConnection(fx.db, owner, seouf, {
      centerId: fx.seoufId,
      instanceId: OTHER_INSTANCE,
      token: TOKEN2,
      perMinute: 10,
    });
    for (const centerId of [fx.miamiId, fx.seoufId]) {
      const input = { centerId, instanceId: INSTANCE, token: "fake-token-manager", perMinute: 50 };
      await expect(saveWhatsAppConnection(fx.db, manager, miami, input)).rejects.toBeInstanceOf(ForbiddenError);
      await expect(getWhatsAppConnection(fx.db, manager, miami, centerId)).rejects.toBeInstanceOf(ForbiddenError);
      await expect(deleteWhatsAppConnection(fx.db, manager, miami, centerId)).rejects.toBeInstanceOf(ForbiddenError);
      await expect(testWhatsAppConnection(fx.db, manager, miami, centerId)).rejects.toBeInstanceOf(ForbiddenError);
    }
    await expect(listWhatsAppConnections(fx.db, manager)).rejects.toBeInstanceOf(ForbiddenError);
    expect(openSecret((await stored(fx.miamiId)).tokenCipher)).toBe(TOKEN);
    expect(openSecret((await stored(fx.seoufId)).tokenCipher)).toBe(TOKEN2);
    expect((await stored(fx.miamiId)).perMinute).toBe(10);
    expect(await logs()).toHaveLength(2);
  });

  it("the owner reaches every branch whatever their switcher is on; a bad id reads as not found", async () => {
    await saveWhatsAppConnection(fx.db, owner, miami, {
      centerId: fx.seoufId,
      instanceId: OTHER_INSTANCE,
      token: TOKEN2,
      perMinute: 10,
    });
    expect(await getWhatsAppConnection(fx.db, owner, miami, fx.seoufId)).toMatchObject({ instanceId: OTHER_INSTANCE });
    await expect(getWhatsAppConnection(fx.db, owner, miami, "nope")).rejects.toBeInstanceOf(NotFoundError);
    await expect(
      getWhatsAppConnection(fx.db, owner, miami, "00000000-0000-4000-8000-000000000000"),
    ).rejects.toBeInstanceOf(NotFoundError);
  });

  it("a soft-deleted branch reads as not found to get, save and delete", async () => {
    await saveWhatsAppConnection(fx.db, owner, seouf, {
      centerId: fx.seoufId,
      instanceId: OTHER_INSTANCE,
      token: TOKEN2,
      perMinute: 10,
    });
    await fx.db.update(centers).set({ deletedAt: new Date(), purgeAfter: new Date(Date.now() + 7 * 86_400_000) }).where(eq(centers.id, fx.seoufId));
    try {
      const input = { centerId: fx.seoufId, instanceId: INSTANCE, token: TOKEN, perMinute: 10 };
      await expect(getWhatsAppConnection(fx.db, owner, seouf, fx.seoufId)).rejects.toBeInstanceOf(NotFoundError);
      await expect(saveWhatsAppConnection(fx.db, owner, seouf, input)).rejects.toBeInstanceOf(NotFoundError);
      await expect(deleteWhatsAppConnection(fx.db, owner, seouf, fx.seoufId)).rejects.toBeInstanceOf(NotFoundError);
      expect(openSecret((await stored(fx.seoufId)).tokenCipher)).toBe(TOKEN2);
    } finally {
      await fx.db.update(centers).set({ deletedAt: null, purgeAfter: null }).where(eq(centers.id, fx.seoufId));
    }
  });

  it("listWhatsAppConnections maps each connected branch to its view, never the token", async () => {
    expect((await listWhatsAppConnections(fx.db, owner)).size).toBe(0);
    await saveWhatsAppConnection(fx.db, owner, miami, {
      centerId: fx.miamiId,
      instanceId: INSTANCE,
      token: TOKEN,
      perMinute: 30,
    });
    const map = await listWhatsAppConnections(fx.db, owner);
    expect([...map.entries()]).toEqual([[fx.miamiId, { instanceId: INSTANCE, perMinute: 30, hasToken: true }]]);
    expect(map.has(fx.seoufId)).toBe(false);
    expect(JSON.stringify([...map.values()])).not.toContain(TOKEN);
  });

  it("one activity row per write, and no row's details contain the token", async () => {
    await saveWhatsAppConnection(fx.db, owner, miami, {
      centerId: fx.miamiId,
      instanceId: INSTANCE,
      token: TOKEN,
      perMinute: 10,
    });
    await saveWhatsAppConnection(fx.db, owner, miami, {
      centerId: fx.miamiId,
      instanceId: INSTANCE,
      token: TOKEN2,
      perMinute: 12,
    });
    await deleteWhatsAppConnection(fx.db, owner, miami, fx.miamiId);
    const rows = await logs();
    expect(rows.map((r) => r.action).sort()).toEqual([
      "whatsapp_connection.create",
      "whatsapp_connection.delete",
      "whatsapp_connection.update",
    ]);
    for (const r of rows) {
      expect(r.centerId).toBe(fx.miamiId);
      expect(r.entityId).toBe(fx.miamiId);
      const text = JSON.stringify(r.details);
      expect(text).not.toContain(TOKEN);
      expect(text).not.toContain(TOKEN2);
      expect(text).not.toContain("v1.");
    }
    expect(rows.find((r) => r.action === "whatsapp_connection.update")?.details).toEqual({
      instanceId: INSTANCE,
      perMinute: 12,
      tokenChanged: true,
    });
    expect(await stored(fx.miamiId)).toBeUndefined();
    expect(await getWhatsAppConnection(fx.db, owner, miami, fx.miamiId)).toBeNull();
    // Nothing left to disconnect.
    await expect(deleteWhatsAppConnection(fx.db, owner, miami, fx.miamiId)).rejects.toBeInstanceOf(NotFoundError);
  });

  it("test and loadSender use the stored token through an injected fetch", async () => {
    const calls: { url: string; auth: string }[] = [];
    let status = 200;
    const fake = (async (input: RequestInfo | URL, init?: RequestInit) => {
      calls.push({ url: String(input), auth: (init?.headers as Record<string, string>).Authorization });
      return new Response("{}", { status });
    }) as typeof fetch;

    expect(await testWhatsAppConnection(fx.db, owner, miami, fx.miamiId, { fetch: fake })).toBe(false);
    expect(calls).toHaveLength(0);
    expect(await loadSender(fx.db, fx.miamiId, { fetch: fake })).toBeNull();

    await saveWhatsAppConnection(fx.db, owner, miami, {
      centerId: fx.miamiId,
      instanceId: INSTANCE,
      token: TOKEN,
      perMinute: 15,
    });
    expect(await testWhatsAppConnection(fx.db, owner, miami, fx.miamiId, { fetch: fake })).toBe(true);
    status = 401;
    expect(await testWhatsAppConnection(fx.db, owner, miami, fx.miamiId, { fetch: fake })).toBe(false);
    expect(calls).toEqual([
      { url: `${HYPERSENDER_BASE}/${INSTANCE}/contacts/get-all?per_page=1`, auth: `Bearer ${TOKEN}` },
      { url: `${HYPERSENDER_BASE}/${INSTANCE}/contacts/get-all?per_page=1`, auth: `Bearer ${TOKEN}` },
    ]);

    const sender = await loadSender(fx.db, fx.miamiId, { fetch: fake });
    expect(sender?.perMinute).toBe(15);
    status = 201;
    expect(await sender!.client.checkConnection()).toBe(true);
    expect(calls.at(-1)?.auth).toBe(`Bearer ${TOKEN}`);
    // Testing writes nothing to the log.
    expect((await logs()).map((r) => r.action)).toEqual(["whatsapp_connection.create"]);
  });

  it("a stored token that can't be opened calls nothing and answers as a refused token, logged without secrets", async () => {
    await saveWhatsAppConnection(fx.db, owner, miami, { centerId: fx.miamiId, instanceId: INSTANCE, token: TOKEN, perMinute: 12 });
    const sealed = (await stored(fx.miamiId)).tokenCipher;
    const broken = `${sealed.slice(0, -2)}${sealed.endsWith("AA") ? "BB" : "AA"}`;
    await fx.db.update(whatsappConnections).set({ tokenCipher: broken }).where(eq(whatsappConnections.centerId, fx.miamiId));
    const calls: string[] = [];
    const fake = (async (input: RequestInfo | URL) => {
      calls.push(String(input));
      return new Response("{}", { status: 200 });
    }) as typeof fetch;
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const sender = await loadSender(fx.db, fx.miamiId, { fetch: fake });
      expect(sender?.perMinute).toBe(12);
      expect(await sender!.client.sendText("201012345678@c.us", "hi")).toMatchObject({ ok: false, retry: false, auth: true });
      expect(await sender!.client.queuedResult("q-1")).toEqual({ state: "auth" });
      expect(await testWhatsAppConnection(fx.db, owner, miami, fx.miamiId, { fetch: fake })).toBe(false);
      expect(calls).toHaveLength(0);
      const logged = errors.mock.calls.map((x) => x.map(String).join(" ")).join("\n");
      expect(logged).toContain("can't be opened");
      expect(logged).not.toContain(TOKEN);
      expect(logged).not.toContain(broken);
    } finally {
      errors.mockRestore();
    }
  });
});
