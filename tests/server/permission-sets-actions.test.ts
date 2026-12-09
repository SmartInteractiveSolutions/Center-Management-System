import { eq } from "drizzle-orm";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { permissionSets } from "@/db/schema";
import { PERMISSIONS } from "@/lib/permissions";
import type { Actor } from "@/server/actor";
import { createFixture, makeActor, makePermissionSet, type Fixture } from "../helpers/fixtures";
import { testScope } from "../helpers/scope";

const h = vi.hoisted(() => ({
  fx: null as unknown as Fixture,
  actor: null as unknown as Actor,
  scope: "miami" as "all" | "miami",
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
// The real `authorize` runs; only the session lookups are replaced.
vi.mock("@/server/session", () => ({
  getActor: async () => h.actor,
  getCenterScope: async () => testScope(h.fx, h.scope === "all" ? "all" : h.fx.miamiId),
  requireArea: async () => h.actor,
}));

import {
  createPermissionSetAction,
  deletePermissionSetAction,
  updatePermissionSetAction,
} from "@/app/[lang]/(admin)/admin/permission-sets/actions";

let owner: Actor;
let allKeysStaff: Actor;

function form(fields: Record<string, string | string[]>): FormData {
  const f = new FormData();
  for (const [k, v] of Object.entries(fields)) {
    for (const item of Array.isArray(v) ? v : [v]) f.append(k, item);
  }
  return f;
}

async function setRow(id: string) {
  const [row] = await h.fx.db.select().from(permissionSets).where(eq(permissionSets.id, id));
  return row;
}

beforeAll(async () => {
  h.fx = await createFixture();
  owner = await makeActor(h.fx, { role: "owner", username: "action.owner" });
  allKeysStaff = await makeActor(h.fx, {
    role: "staff",
    center: "miami",
    username: "action.staff",
    permissions: [...PERMISSIONS],
  });
});

beforeEach(() => {
  h.actor = owner;
  h.scope = "miami";
});

describe("permission set actions", () => {
  it("the owner's create returns ok and the id, with every ticked cell", async () => {
    const r = await createPermissionSetAction(
      null,
      form({ name: "استقبال", nameEn: "Reception", scope: "branch", permissions: ["rooms.add", "groups.view"] }),
    );
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const row = await setRow(r.data.id);
    expect(row).toMatchObject({
      centerId: h.fx.miamiId,
      name: "استقبال",
      nameEn: "Reception",
      permissions: ["groups.view", "rooms.view", "rooms.add"],
    });
  });

  it("update and delete reach the service", async () => {
    const id = await makePermissionSet(h.fx, { center: "miami", name: "to-edit", permissions: ["groups.view"] });
    const u = await updatePermissionSetAction(id, null, form({ name: "edited", nameEn: "", scope: "all" }));
    expect(u.ok).toBe(true);
    expect(await setRow(id)).toMatchObject({ name: "edited", nameEn: null, centerId: null, permissions: [] });
    expect((await deletePermissionSetAction(id)).ok).toBe(true);
    expect(await setRow(id)).toBeUndefined();
  });

  it("a staff actor is forbidden, even holding every key", async () => {
    h.actor = allKeysStaff;
    const r = await createPermissionSetAction(null, form({ name: "staff-made", scope: "branch" }));
    expect(r).toMatchObject({ ok: false, error: { code: "forbidden" } });
    const rows = await h.fx.db.select().from(permissionSets).where(eq(permissionSets.name, "staff-made"));
    expect(rows).toHaveLength(0);
  });

  it("a duplicate name comes back on the name field; a malformed id is notFound", async () => {
    const dup = await createPermissionSetAction(null, form({ name: "استقبال", scope: "branch" }));
    expect(dup).toMatchObject({ ok: false, fieldErrors: { name: { code: "setNameTaken" } } });
    expect(await deletePermissionSetAction("../x")).toMatchObject({ ok: false, error: { code: "notFound" } });
  });
});
