import { eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { studentCards, students, termCleanups, user } from "@/db/schema";
import { NotFoundError } from "@/lib/errors";
import type { Actor } from "@/server/actor";
import type { CenterScope } from "@/server/scope";
import {
  assignNewCard,
  getStudentCardPrintData,
  lookupCardForStudent,
  reprintRecorded,
} from "@/server/students/cards";
import { createStudentLogin, resetLinkedLoginPassword, setLinkedLoginActive } from "@/server/students/logins";
import { studentHistory } from "@/server/students/student-reads";
import { createFixture, makeActor, makeBatch, makeStudent, type Fixture } from "../../helpers/fixtures";
import { testScope } from "../../helpers/scope";

// A student hidden by a new-term clean-up (a real `term_cleanups` row and `students.cleanup_id`)
// is invisible outside the clean-up's own screens: the profile's services treat it as not found.

let fx: Fixture;
let owner: Actor;
let miami: CenterScope;

beforeAll(async () => {
  fx = await createFixture();
  owner = await makeActor(fx, { role: "owner", username: "owner1" });
  miami = await testScope(fx, fx.miamiId);
});

async function failure(p: Promise<unknown>) {
  const err = await p.then(() => null, (e: unknown) => e);
  expect(err).not.toBeNull();
  return err;
}

/** Hides the students under one clean-up of Miami. */
async function hide(...ids: string[]) {
  const [cleanup] = await fx.db
    .insert(termCleanups)
    .values({ centerId: fx.miamiId, purgeAfter: new Date(Date.now() + 7 * 864e5) })
    .returning();
  for (const id of ids) await fx.db.update(students).set({ cleanupId: cleanup.id }).where(eq(students.id, id));
}

describe("a student hidden by a clean-up", () => {
  it("is not found by the card, login and history services; nothing changes", async () => {
    const withLogin = await makeStudent(fx, "miami");
    await createStudentLogin(fx.db, fx.auth, owner, miami, withLogin.id, { password: "first-pass-1" });
    const noLogin = await makeStudent(fx, "miami");
    const [fresh] = (await makeBatch(fx, "miami", 1)).codes;
    await hide(withLogin.id, noLogin.id);
    const [linked] = await fx.db.select({ userId: students.userId }).from(students).where(eq(students.id, withLogin.id));

    // One at a time, each a thunk, so no refusal is left unhandled while another runs.
    const calls: [string, () => Promise<unknown>][] = [
      ["assignNewCard", () => assignNewCard(fx.db, owner, miami, withLogin.id, fresh)],
      ["lookupCardForStudent", () => lookupCardForStudent(fx.db, owner, miami, withLogin.id, fresh)],
      ["getStudentCardPrintData", () => getStudentCardPrintData(fx.db, owner, miami, withLogin.id)],
      ["reprintRecorded", () => reprintRecorded(fx.db, owner, miami, withLogin.id)],
      ["createStudentLogin", () => createStudentLogin(fx.db, fx.auth, owner, miami, noLogin.id, { password: "first-pass-1" })],
      [
        "resetLinkedLoginPassword",
        () => resetLinkedLoginPassword(fx.db, fx.auth, owner, miami, "student", withLogin.id, { password: "second-pass-2" }),
      ],
      ["setLinkedLoginActive(false)", () => setLinkedLoginActive(fx.db, owner, miami, "student", withLogin.id, false)],
      ["setLinkedLoginActive(true)", () => setLinkedLoginActive(fx.db, owner, miami, "student", withLogin.id, true)],
      ["studentHistory", () => studentHistory(fx.db, owner, miami, withLogin.id)],
    ];
    for (const [name, call] of calls) expect(await failure(call()), name).toBeInstanceOf(NotFoundError);

    const [card] = await fx.db.select().from(studentCards).where(eq(studentCards.code, fresh));
    expect(card.status).toBe("blank");
    const [u] = await fx.db.select().from(user).where(eq(user.id, linked.userId!));
    expect(u.banned).not.toBe(true);
    const [row] = await fx.db.select({ userId: students.userId }).from(students).where(eq(students.id, noLogin.id));
    expect(row.userId).toBeNull();
  });
});
