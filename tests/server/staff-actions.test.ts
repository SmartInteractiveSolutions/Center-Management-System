import { eq } from "drizzle-orm";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { user } from "@/db/schema";
import type { Actor } from "@/server/actor";
import { createFixture, makeActor, type Fixture } from "../helpers/fixtures";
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
  setAccountPermissionsAction,
  updateAccountAction,
} from "@/app/[lang]/(admin)/admin/staff/actions";

let owner: Actor;
let target: Actor;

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
  target = await makeActor(h.fx, {
    role: "staff",
    center: "miami",
    username: "action.target",
    permissions: ["attendance.take"],
  });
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

  it("setAccountPermissionsAction saves", async () => {
    const r = await setAccountPermissionsAction(
      target.userId,
      null,
      form({ permissions: ["attendance.take", "students.view"] }),
    );
    expect(r.ok).toBe(true);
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

  it("createAccountAction redirects to the new account's page", async () => {
    h.scope = "miami";
    await expect(
      createAccountAction(
        "en",
        null,
        form({
          name: "New Staff",
          username: "new.staff",
          password: "password-1",
          role: "staff",
        }),
      ),
    ).rejects.toThrow(/^redirect:\/en\/admin\/staff\/[A-Za-z0-9]{32}$/);
  });
});
