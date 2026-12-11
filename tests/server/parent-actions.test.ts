import { eq } from "drizzle-orm";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { parents } from "@/db/schema";
import type { Permission } from "@/lib/permissions";
import type { Actor } from "@/server/actor";
import { createFixture, makeActor, makeParent, makeStudent, type Fixture } from "../helpers/fixtures";
import { testScope } from "../helpers/scope";

const h = vi.hoisted(() => ({
  fx: null as unknown as Fixture,
  actor: null as unknown as Actor,
  scope: "miami" as "all" | "miami",
}));

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/navigation", () => ({ unstable_rethrow: () => {} }));
vi.mock("@/server/log", () => ({ logServerError: vi.fn() }));
vi.mock("@/db/client", () => ({
  get db() {
    return h.fx.db;
  },
}));
// The real `authorize` and services run; only the session lookups are replaced.
vi.mock("@/server/session", () => ({
  getActor: async () => h.actor,
  getCenterScope: async () => testScope(h.fx, h.scope === "all" ? "all" : h.fx.miamiId),
  requireArea: async () => h.actor,
}));

import { createParentAction, deleteParentAction } from "@/app/[lang]/(admin)/admin/parents/actions";

let seq = 0;
const staff = (permissions: Permission[]) =>
  makeActor(h.fx, { role: "staff", center: "miami", username: `pa.staff${++seq}`, permissions });

function form(fields: Record<string, string>): FormData {
  const f = new FormData();
  for (const [k, v] of Object.entries(fields)) f.append(k, v);
  return f;
}

let phone = 0;
const newPhone = () => `0122${String(++phone).padStart(7, "0")}`;
const create = () => createParentAction(null, form({ name: "ولي أمر جديد", phone: newPhone() }));

async function deletable(): Promise<string> {
  return (await makeParent(h.fx, "miami", { name: "ولي أمر لوحده", phone: newPhone() })).id;
}

async function isDeleted(id: string): Promise<boolean> {
  const [row] = await h.fx.db.select({ deletedAt: parents.deletedAt }).from(parents).where(eq(parents.id, id));
  return row.deletedAt !== null;
}

let owner: Actor;

beforeAll(async () => {
  h.fx = await createFixture();
  owner = await makeActor(h.fx, { role: "owner", username: "pa.owner" });
});

beforeEach(() => {
  h.scope = "miami";
});

describe("«ولي أمر جديد» and «امسح ولي الأمر»: who may", () => {
  const cases: { who: string; actor: () => Promise<Actor>; add: boolean; del: boolean }[] = [
    { who: "owner", actor: async () => owner, add: true, del: true },
    { who: "manager", actor: () => makeActor(h.fx, { role: "manager", center: "miami", username: `pa.mgr${++seq}` }), add: true, del: true },
    { who: "staff with parents.add", actor: () => staff(["parents.view", "parents.add"]), add: true, del: false },
    { who: "staff with parents.delete", actor: () => staff(["parents.view", "parents.delete"]), add: false, del: true },
    { who: "staff with parents.view and parents.edit", actor: () => staff(["parents.view", "parents.edit"]), add: false, del: false },
    // Registering a student makes a family as part of its form, but not on its own.
    { who: "staff with students.add", actor: () => staff(["students.view", "students.add"]), add: false, del: false },
  ];

  it.each(cases)("$who: add $add, delete $del", async ({ actor, add, del }) => {
    h.actor = await actor();
    const created = await create();
    if (add) {
      expect(created).toMatchObject({ ok: true, data: { id: expect.any(String) } });
    } else {
      expect(created).toEqual({ ok: false, error: { code: "forbidden" }, fieldErrors: undefined });
    }

    const id = await deletable();
    const deleted = await deleteParentAction(id);
    expect(deleted.ok).toBe(del);
    if (!del) expect(deleted).toMatchObject({ error: { code: "forbidden" } });
    expect(await isDeleted(id)).toBe(del);
  });

  it("a new family needs one branch chosen; a phone another family holds is refused on the phone field", async () => {
    h.actor = owner;
    h.scope = "all";
    expect(await create()).toMatchObject({ ok: false, error: { code: "chooseBranch" } });

    h.scope = "miami";
    const taken = newPhone();
    const first = await createParentAction(null, form({ name: "أسرة", phone: taken }));
    expect(first.ok).toBe(true);
    // The same phone typed another way is the same family.
    const again = await createParentAction(null, form({ name: "أسرة تانية", phone: `+20 ${taken.slice(1)}` }));
    expect(again).toMatchObject({
      ok: false,
      fieldErrors: { phone: { code: "parentPhoneTaken", params: { parentId: first.ok ? first.data.id : "" } } },
    });
  });

  it("delete is refused with parentHasStudents while the family has a student; a bad id is not found", async () => {
    h.actor = owner;
    const id = await deletable();
    await makeStudent(h.fx, "miami", { parentId: id });
    expect(await deleteParentAction(id)).toMatchObject({ ok: false, error: { code: "parentHasStudents" } });
    expect(await isDeleted(id)).toBe(false);
    expect(await deleteParentAction("not-a-uuid")).toMatchObject({ ok: false, error: { code: "notFound" } });
  });
});
