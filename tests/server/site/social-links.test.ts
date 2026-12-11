import { eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { activityLog, socialLinks } from "@/db/schema";
import { ForbiddenError, NotFoundError, ValidationError } from "@/lib/errors";
import { PERMISSIONS } from "@/lib/permissions";
import type { Actor } from "@/server/actor";
import {
  createSocialLink,
  deleteSocialLink,
  listSocialLinks,
  moveSocialLink,
  updateSocialLink,
} from "@/server/site/social-links";
import { createFixture, makeActor, type Fixture } from "../../helpers/fixtures";

let fx: Fixture;
let owner: Actor;

beforeAll(async () => {
  fx = await createFixture();
  owner = await makeActor(fx, { role: "owner", username: "owner1" });
});

const link = (over: Record<string, unknown> = {}) => ({
  label: "قناة ثانوي",
  url: "https://wa.me/201000000000",
  kind: "whatsapp",
  ...over,
});

const logs = async () => fx.db.select().from(activityLog).where(eq(activityLog.entity, "socialLink"));

async function fieldError(p: Promise<unknown>) {
  const err = await p.then(() => null, (e: unknown) => e);
  expect(err).toBeInstanceOf(ValidationError);
  return (err as ValidationError).fieldErrors;
}

describe("social links service", () => {
  it("owner creates, edits, reorders and deletes a link, one activity row each", async () => {
    const a = await createSocialLink(fx.db, owner, link({ label: " أ ", url: " https://a.example/x " }));
    const b = await createSocialLink(fx.db, owner, link({ label: "ب", kind: "facebook" }));
    expect((await listSocialLinks(fx.db)).map((l) => [l.label, l.url, l.sortOrder])).toEqual([
      ["أ", "https://a.example/x", 0],
      ["ب", "https://wa.me/201000000000", 1],
    ]);

    await updateSocialLink(fx.db, owner, a.id, link({ label: "أ2", kind: "website", url: "https://a.example/y" }));
    await moveSocialLink(fx.db, owner, b.id, "up");
    expect((await listSocialLinks(fx.db)).map((l) => [l.label, l.kind])).toEqual([
      ["ب", "facebook"],
      ["أ2", "website"],
    ]);
    await deleteSocialLink(fx.db, owner, a.id);
    expect((await listSocialLinks(fx.db)).map((l) => l.id)).toEqual([b.id]);

    const rows = await logs();
    expect(rows.map((r) => r.action).sort()).toEqual([
      "social_link.create",
      "social_link.create",
      "social_link.delete",
      "social_link.move",
      "social_link.update",
    ]);
    expect(rows.every((r) => r.centerId === null)).toBe(true);
    await deleteSocialLink(fx.db, owner, b.id);
    await fx.db.delete(activityLog).where(eq(activityLog.entity, "socialLink"));
  });

  it("staff with every grant cannot write links (ForbiddenError)", async () => {
    const staff = await makeActor(fx, {
      role: "staff",
      center: "miami",
      username: "staffall",
      permissions: [...PERMISSIONS],
    });
    const { id } = await createSocialLink(fx.db, owner, link());
    await expect(createSocialLink(fx.db, staff, link())).rejects.toBeInstanceOf(ForbiddenError);
    await expect(updateSocialLink(fx.db, staff, id, link())).rejects.toBeInstanceOf(ForbiddenError);
    await expect(moveSocialLink(fx.db, staff, id, "down")).rejects.toBeInstanceOf(ForbiddenError);
    await expect(deleteSocialLink(fx.db, staff, id)).rejects.toBeInstanceOf(ForbiddenError);
    expect(await listSocialLinks(fx.db)).toHaveLength(1);
    await deleteSocialLink(fx.db, owner, id);
  });

  it("a manager can write links", async () => {
    const manager = await makeActor(fx, { role: "manager", center: "miami", username: "mgr1" });
    const { id } = await createSocialLink(fx.db, manager, link());
    await deleteSocialLink(fx.db, manager, id);
  });

  it("rejects http://, javascript: and a 501-char url (ValidationError on url)", async () => {
    expect((await fieldError(createSocialLink(fx.db, owner, link({ url: "http://a.example" }))))?.url?.code).toBe("httpsUrl");
    expect((await fieldError(createSocialLink(fx.db, owner, link({ url: "javascript:alert(1)" }))))?.url?.code).toBe("httpsUrl");
    expect((await fieldError(createSocialLink(fx.db, owner, link({ url: "data:text/html,x" }))))?.url?.code).toBe("httpsUrl");
    const long = `https://a.example/${"x".repeat(501 - "https://a.example/".length)}`;
    expect(long).toHaveLength(501);
    expect((await fieldError(createSocialLink(fx.db, owner, link({ url: long }))))?.url?.code).toBe("tooLong");
    expect(await listSocialLinks(fx.db)).toEqual([]);
  });

  it("rejects a bad url on the update path too, leaving the link unchanged", async () => {
    const { id } = await createSocialLink(fx.db, owner, link({ label: "keep" }));
    for (const url of ["http://a.example", "javascript:alert(1)", "data:text/html,x", `https://a.example/${"x".repeat(490)}`]) {
      expect(Object.keys((await fieldError(updateSocialLink(fx.db, owner, id, link({ url })))) ?? {})).toEqual(["url"]);
    }
    expect((await listSocialLinks(fx.db)).map((l) => [l.label, l.url])).toEqual([["keep", "https://wa.me/201000000000"]]);
    expect((await logs()).filter((r) => r.action === "social_link.update")).toEqual([]);
    await deleteSocialLink(fx.db, owner, id);
  });

  it("the database itself refuses a url that is not https", async () => {
    await expect(
      fx.db.insert(socialLinks).values({ label: "x", url: "http://a.example", kind: "website" }),
    ).rejects.toThrow();
  });

  it("rejects an unknown kind", async () => {
    expect(Object.keys((await fieldError(createSocialLink(fx.db, owner, link({ kind: "myspace" })))) ?? {})).toEqual(["kind"]);
  });

  it("listSocialLinks orders by sortOrder and works without an actor", async () => {
    const x = await createSocialLink(fx.db, owner, link({ label: "x" }));
    const y = await createSocialLink(fx.db, owner, link({ label: "y" }));
    await fx.db.update(socialLinks).set({ sortOrder: 9 }).where(eq(socialLinks.id, x.id));
    await fx.db.update(socialLinks).set({ sortOrder: 3 }).where(eq(socialLinks.id, y.id));
    expect((await listSocialLinks(fx.db)).map((l) => l.label)).toEqual(["y", "x"]);
    await deleteSocialLink(fx.db, owner, x.id);
    await deleteSocialLink(fx.db, owner, y.id);
  });

  it("moving the first link up changes nothing and records nothing", async () => {
    const first = await createSocialLink(fx.db, owner, link({ label: "first" }));
    const last = await createSocialLink(fx.db, owner, link({ label: "last" }));
    const before = (await logs()).length;
    await moveSocialLink(fx.db, owner, first.id, "up");
    await moveSocialLink(fx.db, owner, last.id, "down");
    expect((await listSocialLinks(fx.db)).map((l) => l.label)).toEqual(["first", "last"]);
    expect((await logs()).length).toBe(before);
    await deleteSocialLink(fx.db, owner, first.id);
    await deleteSocialLink(fx.db, owner, last.id);
  });

  it("moving a link whose neighbour shares its sortOrder still swaps them", async () => {
    const p = await createSocialLink(fx.db, owner, link({ label: "p" }));
    const q = await createSocialLink(fx.db, owner, link({ label: "q" }));
    await fx.db.update(socialLinks).set({ sortOrder: 0 });
    await moveSocialLink(fx.db, owner, q.id, "up");
    expect((await listSocialLinks(fx.db)).map((l) => l.label)).toEqual(["q", "p"]);
    await deleteSocialLink(fx.db, owner, p.id);
    await deleteSocialLink(fx.db, owner, q.id);
  });

  it("updating a missing id throws NotFoundError", async () => {
    const missing = "00000000-0000-4000-8000-000000000000";
    await expect(updateSocialLink(fx.db, owner, missing, link())).rejects.toBeInstanceOf(NotFoundError);
    await expect(deleteSocialLink(fx.db, owner, missing)).rejects.toBeInstanceOf(NotFoundError);
    await expect(moveSocialLink(fx.db, owner, missing, "up")).rejects.toBeInstanceOf(NotFoundError);
    await expect(updateSocialLink(fx.db, owner, "nope", link())).rejects.toBeInstanceOf(NotFoundError);
  });
});
