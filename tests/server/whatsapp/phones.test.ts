import { eq } from "drizzle-orm";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { activityLog, campaignRecipients, campaigns, phoneSends, whatsappPhones, whatsappSenders } from "@/db/schema";
import { ForbiddenError, NotFoundError, ValidationError } from "@/lib/errors";
import { LINK_MS } from "@/lib/whatsapp/phones";
import type { Actor } from "@/server/actor";
import { createFixture, makeActor, type Fixture } from "../../helpers/fixtures";
import { makePhone, makeSender } from "../../helpers/phones";

vi.mock("server-only", () => ({}));
import { branchPhones, createPhone, listPhones, relinkPhone, removePhone, setPhoneEnabled, updatePhone } from "@/server/whatsapp/phones";
import { createSender, listSenders, removeSender, senderByKey } from "@/server/whatsapp/senders";

let fx: Fixture;
let owner: Actor;
let manager: Actor;
const NOON = new Date("2026-12-13T10:00:00Z");

beforeAll(async () => {
  fx = await createFixture();
  owner = await makeActor(fx, { role: "owner", username: "ownerphones" });
  manager = await makeActor(fx, { role: "manager", center: "miami", username: "mgrphones" });
});
beforeEach(async () => {
  await fx.db.delete(campaigns);
  await fx.db.delete(whatsappPhones);
  await fx.db.delete(whatsappSenders);
  await fx.db.delete(activityLog);
});

const row = async (id: string) => (await fx.db.select().from(whatsappPhones).where(eq(whatsappPhones.id, id)))[0];
const actions = async () => (await fx.db.select().from(activityLog)).map((l) => l.action).sort();
const errorOf = (p: Promise<unknown>) => p.then(() => null, (e: unknown) => e as ValidationError);

describe("sending computers", () => {
  it("gives its key once, keeps only a hash, and knows it by the key", async () => {
    const { id, token } = await createSender(fx.db, owner, { name: " Front desk " });
    const [saved] = await fx.db.select().from(whatsappSenders);
    expect(saved).toMatchObject({ id, name: "Front desk", createdBy: owner.userId, lastSeenAt: null });
    expect(JSON.stringify(saved)).not.toContain(token);
    expect(JSON.stringify(await listSenders(fx.db, owner))).not.toContain(saved.tokenHash);
    expect(await senderByKey(fx.db, `Bearer ${token}`)).toEqual({ id });
    for (const bad of [null, "", token, `Bearer ${token}x`, `Bearer ${"A".repeat(43)}`, `bearer ${token}`]) {
      expect(await senderByKey(fx.db, bad), String(bad).slice(0, 8)).toBeNull();
    }
    expect((await errorOf(createSender(fx.db, owner, { name: " " })))!.fieldErrors).toEqual({ name: { code: "required" } });
  });

  it("removed: its key stops, its phones must be linked again, and what it had in hand is failed", async () => {
    const { id, token } = await createSender(fx.db, owner, { name: "Desk" });
    const phone = await makePhone(fx, fx.miamiId, id);
    const [c] = await fx.db.insert(campaigns).values({ centerId: fx.miamiId, name: "x", message: "x", status: "sending" }).returning();
    await fx.db.insert(campaignRecipients).values({ campaignId: c.id, centerId: fx.miamiId, position: 0, mobile: "01012345678", status: "sending", phoneId: phone });
    expect((await listSenders(fx.db, owner))[0].phones).toBe(1);
    await removeSender(fx.db, owner, id);
    expect(await senderByKey(fx.db, `Bearer ${token}`)).toBeNull();
    expect(await row(phone)).toMatchObject({ state: "unlinked", senderId: null });
    expect((await fx.db.select().from(campaignRecipients))[0].status).toBe("failed");
    expect(await actions()).toEqual(["whatsapp_sender.create", "whatsapp_sender.delete"]);
    await expect(removeSender(fx.db, owner, id)).rejects.toBeInstanceOf(NotFoundError);
  });
});

describe("phones", () => {
  it("only the developer and the owner manage them", async () => {
    const sender = await makeSender(fx);
    const id = await makePhone(fx, fx.miamiId, sender);
    for (const call of [
      listSenders(fx.db, manager), createSender(fx.db, manager, { name: "x" }), removeSender(fx.db, manager, sender),
      listPhones(fx.db, manager), createPhone(fx.db, manager, { centerId: fx.miamiId, senderId: sender, label: "x" }),
      relinkPhone(fx.db, manager, id, sender), updatePhone(fx.db, manager, id, {}), setPhoneEnabled(fx.db, manager, id, false),
      removePhone(fx.db, manager, id),
    ]) {
      await expect(call).rejects.toBeInstanceOf(ForbiddenError);
    }
  });

  it("a new one waits for its code to be scanned, with careful limits to begin with", async () => {
    const sender = await makeSender(fx);
    const { id } = await createPhone(fx.db, owner, { centerId: fx.seoufId, senderId: sender, label: "Seouf 1" }, NOON);
    expect(await row(id)).toMatchObject({
      centerId: fx.seoufId, senderId: sender, label: "Seouf 1", state: "linking", mobile: null, enabled: true,
      perDay: 100, perMinute: 4, fromMinute: 540, toMinute: 1260, linkUntil: new Date(NOON.getTime() + LINK_MS),
    });
    const at = async (ms: number) => (await listPhones(fx.db, owner, new Date(NOON.getTime() + ms)))[0].state;
    expect(await at(1000)).toBe("linking");
    expect(await at(LINK_MS)).toBe("unlinked"); // even before the computer says so
    expect((await errorOf(createPhone(fx.db, owner, { centerId: fx.miamiId, senderId: sender, label: "" })))!.fieldErrors).toEqual({ label: { code: "required" } });
    expect((await errorOf(createPhone(fx.db, owner, { centerId: fx.miamiId, senderId: crypto.randomUUID(), label: "x" })))!.payload.code).toBe("noSender");
    await expect(createPhone(fx.db, owner, { centerId: crypto.randomUUID(), senderId: sender, label: "x" })).rejects.toBeInstanceOf(NotFoundError);
  });

  it("limits and hours are checked, Arabic digits read; a new speed counts from now", async () => {
    const id = await makePhone(fx, fx.miamiId, await makeSender(fx), { nextAt: new Date("2030-01-01") });
    const good = { label: "A", perDay: "٢٥٠", perMinute: "8", fromMinute: 600, toMinute: 1440 };
    await updatePhone(fx.db, owner, id, good);
    expect(await row(id)).toMatchObject({ label: "A", perDay: 250, perMinute: 8, fromMinute: 600, toMinute: 1440, nextAt: null });
    const fields = async (over: Record<string, unknown>) => (await errorOf(updatePhone(fx.db, owner, id, { ...good, ...over })))!.fieldErrors;
    for (const perDay of ["4", "1001"]) expect(await fields({ perDay })).toMatchObject({ perDay: { code: "perDayRange" } });
    for (const perMinute of ["0", "21"]) expect(await fields({ perMinute })).toMatchObject({ perMinute: { code: "perMinuteRange" } });
    for (const perDay of ["", "x", "1.5"]) expect(await fields({ perDay })).toMatchObject({ perDay: { code: "invalidNumber" } });
    expect(await fields({ fromMinute: 700, toMinute: 700 })).toMatchObject({ toMinute: { code: "hoursOrder" } });
    expect(await row(id)).toMatchObject({ perDay: 250 });
  });

  it("turning it on again clears why it stopped; linking again and removing leave a line in the log", async () => {
    const sender = await makeSender(fx);
    const id = await makePhone(fx, fx.miamiId, sender, { stopReason: "refused", refusals: 5 });
    await setPhoneEnabled(fx.db, owner, id, true);
    expect(await row(id)).toMatchObject({ enabled: true, stopReason: null, refusals: 0 });
    await setPhoneEnabled(fx.db, owner, id, false);
    expect((await row(id)).enabled).toBe(false);
    await relinkPhone(fx.db, owner, id, sender, NOON);
    expect(await row(id)).toMatchObject({ state: "linking", linkUntil: new Date(NOON.getTime() + LINK_MS) });
    await removePhone(fx.db, owner, id);
    expect(await row(id)).toBeUndefined();
    expect(await actions()).toEqual(["whatsapp_phone.delete", "whatsapp_phone.link", "whatsapp_phone.update", "whatsapp_phone.update"]);
  });

  it("says what each has sent today and what holds it back, first things first", async () => {
    const on = await makeSender(fx, "On", NOON);
    const id = await makePhone(fx, fx.miamiId, on, { perDay: 10 });
    await makePhone(fx, fx.seoufId, on);
    const sent = (messages: number, at: Date) => fx.db.insert(phoneSends).values({ id: crypto.randomUUID(), centerId: fx.miamiId, phoneId: id, messages, at });
    await sent(9, new Date("2026-12-12T21:59:00Z")); // yesterday in Cairo
    await sent(3, NOON);
    const look = async (now = NOON) => (await branchPhones(fx.db, fx.miamiId, now)).map((p) => [p.sentToday, p.block]);
    expect(await look()).toEqual([[3, null]]);
    const set = (over: Partial<typeof whatsappPhones.$inferInsert>) => fx.db.update(whatsappPhones).set(over).where(eq(whatsappPhones.id, id));
    await set({ state: "offline" });
    expect(await look()).toEqual([[3, "offline"]]);
    expect(await look(new Date(NOON.getTime() + 7 * 60_000))).toEqual([[3, "computerOff"]]);
    await set({ fromMinute: 0, toMinute: 60 });
    expect(await look()).toEqual([[3, "hours"]]);
    await sent(7, NOON);
    expect(await look()).toEqual([[10, "dayLimit"]]);
    await set({ enabled: false });
    expect(await look()).toEqual([[10, "off"]]);
    await set({ stopReason: "restricted" });
    expect(await look()).toEqual([[10, "stopped"]]);
    await set({ state: "unlinked" });
    expect(await look()).toEqual([[10, "unlinked"]]);
    expect(await branchPhones(fx.db, "nope")).toEqual([]);
  });
});
