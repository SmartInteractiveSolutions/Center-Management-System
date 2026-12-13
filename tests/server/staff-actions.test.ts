import { eq } from "drizzle-orm";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { user } from "@/db/schema";
import type { Actor } from "@/server/actor";
import { createFixture, makeActor, makePermissionSet, type Fixture } from "../helpers/fixtures";
import { testScope } from "../helpers/scope";

const h = vi.hoisted(() => ({
  fx: null as unknown as Fixture,
  actor: null as unknown as Actor,
  scope: "all" as "all" | "miami",
}));

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/navigation", () => ({
  unstable_rethrow: () => {},
  redirect: (url: string) => {
    throw new Error(`redirect:${url}`);
  },
}));
vi.mock("@/db/client", () => ({
  get db() {
    return h.fx.db;
  },
}));
vi.mock("@/server/auth", () => ({
  get auth() {
    return h.fx.auth;
  },
}));
// The real `authorize` runs; only the session lookups are replaced.
vi.mock("@/server/session", () => ({
  getActor: async () => h.actor,
  getCenterScope: async () => testScope(h.fx, h.scope === "all" ? "all" : h.fx.miamiId),
  requireArea: async () => h.actor,
}));

import {
  createAccountAction,
  resetAccountPasswordAction,
  setAccountActiveAction,
  setAccountPermissionSetAction,
  updateAccountAction,
} from "@/app/[lang]/(admin)/admin/staff/actions";

let owner: Actor;
let manager: Actor;
let target: Actor;
let miamiSet: string;
let seoufSet: string;

function form(fields: Record<string, string | string[]>): FormData {
  const f = new FormData();
  for (const [k, v] of Object.entries(fields)) {
    for (const item of Array.isArray(v) ? v : [v]) f.append(k, item);
  }
  return f;
}

beforeAll(async () => {
  h.fx = await createFixture();
  owner = await makeActor(h.fx, { role: "owner", username: "action.owner" });
  manager = await makeActor(h.fx, { role: "manager", center: "miami", username: "action.manager" });
  target = await makeActor(h.fx, {
    role: "staff",
    center: "miami",
    username: "action.target",
    permissions: ["attendance.add"],
  });
  miamiSet = await makePermissionSet(h.fx, { center: "miami", name: "miami-set", permissions: ["groups.view"] });
  seoufSet = await makePermissionSet(h.fx, { center: "seouf", name: "seouf-set", permissions: ["groups.view"] });
});

beforeEach(() => {
  h.actor = owner;
  h.scope = "all";
});

describe("staff actions with a real Better Auth user id", () => {
  it("the id is not a uuid, so the actions must not parse it as one", () => {
    expect(target.userId).toMatch(/^[A-Za-z0-9]{32}$/);
  });

  it("updateAccountAction reaches the service and saves", async () => {
    const r = await updateAccountAction(target.userId, null, form({ name: "Renamed", role: "staff" }));
    expect(r.ok).toBe(true);
    const [row] = await h.fx.db.select().from(user).where(eq(user.id, target.userId));
    expect(row.name).toBe("Renamed");
  });

  it("setAccountPermissionSetAction saves", async () => {
    const r = await setAccountPermissionSetAction(target.userId, null, form({ permissionSetId: miamiSet }));
    expect(r.ok).toBe(true);
    const [row] = await h.fx.db.select().from(user).where(eq(user.id, target.userId));
    expect(row.permissionSetId).toBe(miamiSet);
  });

  it("setAccountPermissionSetAction refuses another branch's set", async () => {
    const r = await setAccountPermissionSetAction(target.userId, null, form({ permissionSetId: seoufSet }));
    expect(r).toMatchObject({ ok: false, fieldErrors: { permissionSetId: { code: "notInBranch" } } });
    const [row] = await h.fx.db.select().from(user).where(eq(user.id, target.userId));
    expect(row.permissionSetId).toBe(miamiSet);
  });

  it("resetAccountPasswordAction saves", async () => {
    const r = await resetAccountPasswordAction(target.userId, null, form({ password: "brand-new-pass-1" }));
    expect(r.ok).toBe(true);
  });

  it("setAccountActiveAction deactivates and reactivates", async () => {
    expect((await setAccountActiveAction(target.userId, false)).ok).toBe(true);
    const [off] = await h.fx.db.select().from(user).where(eq(user.id, target.userId));
    expect(off.banned).toBe(true);
    expect((await setAccountActiveAction(target.userId, true)).ok).toBe(true);
  });

  it("a malformed id is notFound, not a crash", async () => {
    const r = await setAccountActiveAction("../x", false);
    expect(r).toMatchObject({ ok: false, error: { code: "notFound" } });
  });

  it("createAccountAction returns the new id with its set, and doesn't redirect", async () => {
    h.scope = "miami";
    const r = await createAccountAction(
      null,
      form({
        name: "New Staff",
        email: "New.Staff@Saqr.com",
        password: "password-1",
        role: "staff",
        permissionSetId: miamiSet,
      }),
    );
    expect(r).toEqual({ ok: true, data: { id: expect.stringMatching(/^[A-Za-z0-9]{32}$/) } });
    if (!r.ok) return;
    const [row] = await h.fx.db.select().from(user).where(eq(user.id, r.data.id));
    expect(row.permissionSetId).toBe(miamiSet);
    expect(row.email).toBe("new.staff@saqr.com");
    expect(row.username).toBe("new.staff");
    expect(JSON.stringify(r)).not.toContain("password-1");
  });

  it("createAccountAction maps a duplicate email (another case) to the email field", async () => {
    h.scope = "miami";
    const r = await createAccountAction(
      null,
      form({ name: "Dup", email: "NEW.STAFF@saqr.com", password: "password-1", role: "staff", permissionSetId: miamiSet }),
    );
    expect(r).toMatchObject({ ok: false, fieldErrors: { email: { code: "emailTaken" } } });
  });

  it("updateAccountAction saves a new email", async () => {
    const r = await updateAccountAction(
      target.userId,
      null,
      form({ name: "Renamed", role: "staff", email: "Target@Saqr.com" }),
    );
    expect(r.ok).toBe(true);
    const [row] = await h.fx.db.select().from(user).where(eq(user.id, target.userId));
    expect(row.email).toBe("target@saqr.com");
  });

  it("createAccountAction lets an owner create another owner, with no branch", async () => {
    for (const scope of ["all", "miami"] as const) {
      h.scope = scope;
      const r = await createAccountAction(
        null,
        form({ name: `Owner ${scope}`, email: `owner.${scope}@saqr.com`, password: "password-1", role: "owner" }),
      );
      expect(r, scope).toMatchObject({ ok: true });
      if (!r.ok) return;
      const [row] = await h.fx.db.select().from(user).where(eq(user.id, r.data.id));
      expect(row).toMatchObject({ role: "owner", centerId: null, permissionSetId: null });
    }
  });

  it("createAccountAction refuses an owner from a manager, server-side", async () => {
    h.actor = manager;
    h.scope = "miami";
    const r = await createAccountAction(
      null,
      form({ name: "Not an owner", email: "not.an.owner@saqr.com", password: "password-1", role: "owner" }),
    );
    expect(r).toMatchObject({ ok: false, error: { code: "forbidden" } });
    const rows = await h.fx.db.select().from(user).where(eq(user.email, "not.an.owner@saqr.com"));
    expect(rows).toEqual([]);
  });
});
