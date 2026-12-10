import { eq } from "drizzle-orm";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { activityLog, parents, students } from "@/db/schema";
import { ValidationError } from "@/lib/errors";
import type { Actor } from "@/server/actor";
import type { CenterScope } from "@/server/scope";
import * as parentsModule from "@/server/students/parents";
import { deleteStudent, restoreStudent } from "@/server/students/students";
import { createFixture, makeActor, makeParent, makeStudent, type Fixture } from "../../helpers/fixtures";
import { testScope } from "../../helpers/scope";

// `phoneOwner` is wrapped so one call can be made to miss: that stands in for another desk
// giving the phone to a new family between restoreStudent's check and its update, which
// PGlite (one transaction at a time) can't produce for real.
vi.mock("@/server/students/parents", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/server/students/parents")>();
  return { ...real, phoneOwner: vi.fn(real.phoneOwner) };
});

let fx: Fixture;
let owner: Actor;
let miami: CenterScope;

beforeAll(async () => {
  fx = await createFixture();
  owner = await makeActor(fx, { role: "owner", username: "owner1" });
  miami = await testScope(fx, fx.miamiId);
});

describe("restoreStudent, phone taken between the check and the update", () => {
  it("gives the same top-level parentPhoneTaken, with the new family's id, and writes nothing", async () => {
    const parent = await makeParent(fx, "miami", { name: "أب", phone: "01061616161" });
    const s = await makeStudent(fx, "miami", { parentId: parent.id });
    await deleteStudent(fx.db, owner, miami, s.id);
    await fx.db.update(parents).set({ deletedAt: new Date() }).where(eq(parents.id, parent.id));
    const newcomer = await makeParent(fx, "miami", { name: "جديد", phone: "01061616161" });

    // The in-transaction check misses the newcomer; the unique index then refuses the update.
    const phoneOwner = vi.mocked(parentsModule.phoneOwner);
    phoneOwner.mockClear();
    phoneOwner.mockResolvedValueOnce(null);
    const err = await restoreStudent(fx.db, owner, miami, s.id).then(
      () => null,
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(ValidationError);
    expect((err as ValidationError).payload).toEqual({ code: "parentPhoneTaken", params: { parentId: newcomer.id } });
    expect((err as ValidationError).fieldErrors).toBeUndefined();
    // Missed inside the transaction, found after the rollback: the race path, not the check's.
    expect(phoneOwner).toHaveBeenCalledTimes(2);

    expect((await fx.db.select().from(students).where(eq(students.id, s.id)))[0].deletedAt).not.toBeNull();
    expect((await fx.db.select().from(parents).where(eq(parents.id, parent.id)))[0].deletedAt).not.toBeNull();
    const log = await fx.db.select().from(activityLog).where(eq(activityLog.entityId, parent.id));
    expect(log).toEqual([]);
  });
});
