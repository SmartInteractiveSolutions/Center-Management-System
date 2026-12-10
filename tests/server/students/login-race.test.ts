import { and, eq, like } from "drizzle-orm";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { activityLog, students, user } from "@/db/schema";
import { ValidationError } from "@/lib/errors";
import type { Actor } from "@/server/actor";
import * as authUsers from "@/server/auth-users";
import type { CenterScope } from "@/server/scope";
import { createStudentLogin } from "@/server/students/logins";
import { createFixture, makeActor, makeStudent, type Fixture } from "../../helpers/fixtures";
import { testScope } from "../../helpers/scope";

// `createAuthUser` is wrapped so one call can run a whole second `createStudentLogin` first:
// that stands in for another desk making the same student's login between this call's check
// and its insert, which PGlite (one transaction at a time) can't interleave for real.
vi.mock("@/server/auth-users", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/server/auth-users")>();
  return { ...real, createAuthUser: vi.fn(real.createAuthUser) };
});

let fx: Fixture;
let editor: Actor;
let miami: CenterScope;

const PASSWORD = "first-pass-1";

beforeAll(async () => {
  fx = await createFixture();
  editor = await makeActor(fx, {
    role: "staff",
    center: "miami",
    username: "sedit",
    permissions: ["students.view", "students.edit"],
  });
  miami = await testScope(fx, fx.miamiId);
});

describe("createStudentLogin, two desks at once for one student", () => {
  it("leaves one linked login and no orphan account; the other call gets loginExists", async () => {
    const s = await makeStudent(fx, "miami", { code: "M-000501" });
    const create = vi.mocked(authUsers.createAuthUser);
    const real = create.getMockImplementation()!;
    create.mockClear();

    let other: Promise<{ username: string }> | undefined;
    create.mockImplementationOnce(async (...args) => {
      // The other desk runs start to finish while this call is between its check and its insert.
      other = createStudentLogin(fx.db, fx.auth, editor, miami, s.id, { password: "other-pass-2" });
      await other;
      return real(...args);
    });

    const err = await createStudentLogin(fx.db, fx.auth, editor, miami, s.id, { password: PASSWORD }).then(
      () => null,
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(ValidationError);
    expect((err as ValidationError).payload.code).toBe("loginExists");
    expect(await other).toEqual({ username: "m000501" });
    // This call tried m000501 (taken meanwhile), then made m000501_2, which it removed again.
    expect(create.mock.calls.map(([, input]) => input.username)).toEqual(["m000501", "m000501", "m000501_2"]);

    const accounts = await fx.db.select({ id: user.id, username: user.username }).from(user).where(like(user.username, "m000501%"));
    expect(accounts.map((a) => a.username)).toEqual(["m000501"]);
    const [row] = await fx.db.select({ userId: students.userId }).from(students).where(eq(students.id, s.id));
    expect(row.userId).toBe(accounts[0].id);
    expect((await fx.auth.api.signInUsername({ body: { username: "m000501", password: "other-pass-2" } }))?.user.id).toBe(
      accounts[0].id,
    );

    const logged = await fx.db
      .select()
      .from(activityLog)
      .where(and(eq(activityLog.entityId, s.id), eq(activityLog.action, "login.create")));
    expect(logged).toHaveLength(1);
    expect(logged[0].details).toEqual({ kind: "student", username: "m000501" });
  });
});
