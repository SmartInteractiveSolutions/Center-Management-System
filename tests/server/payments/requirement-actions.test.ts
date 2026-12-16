import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { charges } from "@/db/schema";
import type { ActionResult } from "@/lib/action-result";
import type { Permission } from "@/lib/permissions";
import type { Actor } from "@/server/actor";
import { createFixture, makeActor, makeStudent, type Fixture } from "../../helpers/fixtures";
import { testScope } from "../../helpers/scope";
import { closeTestDb } from "../../helpers/test-db";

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

import { revalidatePath } from "next/cache";
import {
  createRequirementAction,
  deleteRequirementAction,
  optInAction,
  optOutAction,
  requirementAction,
  updateRequirementAction,
} from "@/app/[lang]/(admin)/admin/payments/requirements/actions";
import type { RequirementInput } from "@/server/payments/requirements";

// One-off charges' actions (spec 2026-12-14-payments-design §5.8, §6): who may run each.

let owner: Actor;
let viewer: Actor;
let collector: Actor;
let editor: Actor;
const staff = (username: string, permissions: Permission[]) =>
  makeActor(h.fx, { role: "staff", center: "miami", username, permissions });

beforeAll(async () => {
  h.fx = await createFixture();
  owner = await makeActor(h.fx, { role: "owner", username: "ra.owner" });
  viewer = await staff("ra.view", ["payments.view"]);
  collector = await staff("ra.add", ["payments.add"]);
  editor = await staff("ra.edit", ["payments.edit"]);
});
afterAll(async () => {
  await closeTestDb(h.fx.db);
});
beforeEach(() => {
  h.scope = "miami";
  h.actor = owner;
  vi.clearAllMocks();
});

const answer = (res: ActionResult<unknown>) => (res.ok ? "ok" : res.error.code);
const as = async (actor: Actor, call: () => Promise<ActionResult<unknown>>) => {
  h.actor = actor;
  return answer(await call());
};

async function optional() {
  const s = await makeStudent(h.fx, "miami");
  const input: RequirementInput = {
    title: "رحلة",
    amount: 5000,
    optional: true,
    target: { kind: "students", studentIds: [s.id] },
    dueDate: "2030-01-01",
  };
  const res = await createRequirementAction(input);
  if (!res.ok) throw new Error(res.error.code);
  return { id: res.data.id, studentId: s.id, input };
}

describe("who may run each action", () => {
  it("creating, editing, unticking and deleting need payments.edit; ticking also payments.add; reading payments.view", async () => {
    const { id, studentId, input } = await optional();
    const edits = {
      create: () => createRequirementAction(input),
      update: () =>
        updateRequirementAction(id, input, {
          title: input.title,
          amount: input.amount,
          groupId: null,
          levelId: null,
          dueDate: input.dueDate,
        }),
      optOut: () => optOutAction(id, studentId),
      remove: () => deleteRequirementAction(id),
    };
    for (const [name, call] of Object.entries(edits)) {
      for (const a of [viewer, collector]) expect(await as(a, call), name).toBe("forbidden");
    }
    expect(await as(viewer, () => optInAction(id, studentId))).toBe("forbidden");
    expect(await as(collector, () => requirementAction(id))).toBe("forbidden");
    expect(await as(viewer, () => requirementAction(id))).toBe("ok");

    expect(await as(collector, () => optInAction(id, studentId))).toBe("ok");
    expect(await h.fx.db.$count(charges, eq(charges.requirementId, id))).toBe(1);
    for (const [name, call] of Object.entries(edits)) expect(await as(editor, call), name).toBe("ok");
    expect(await h.fx.db.$count(charges, eq(charges.requirementId, id))).toBe(0);
  });

  it("a malformed id is not found; all branches asks for one; a read refreshes nothing", async () => {
    const { id, studentId } = await optional();
    for (const call of [
      () => optInAction("nope", studentId),
      () => optInAction(id, "nope"),
      () => optOutAction(id, "nope"),
      () => deleteRequirementAction("nope"),
      () => requirementAction("nope"),
    ]) {
      expect(answer(await call())).toBe("notFound");
    }
    vi.mocked(revalidatePath).mockClear();
    expect(answer(await requirementAction(id))).toBe("ok");
    expect(revalidatePath).not.toHaveBeenCalled();
    h.scope = "all";
    expect(answer(await optInAction(id, studentId))).toBe("chooseBranch");
    expect(answer(await deleteRequirementAction(id))).toBe("chooseBranch");
    expect(answer(await requirementAction(id))).toBe("ok");
  });
});
