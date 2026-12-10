import { and, eq, inArray, like } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { activityLog, parents, session, students, user } from "@/db/schema";
import { ForbiddenError, NotFoundError, ValidationError } from "@/lib/errors";
import type { Actor } from "@/server/actor";
import { createAuthUser } from "@/server/auth-users";
import type { CenterScope } from "@/server/scope";
import {
  createParentLogin,
  createStudentLogin,
  resetLinkedLoginPassword,
  setLinkedLoginActive,
} from "@/server/students/logins";
import { updateParent } from "@/server/students/parents";
import { deleteStudent, restoreStudent, setStudentActive } from "@/server/students/students";
import { createFixture, makeActor, makeParent, makeStudent, type Fixture } from "../../helpers/fixtures";
import { testScope } from "../../helpers/scope";

let fx: Fixture;
let owner: Actor;
let viewer: Actor;
let studentEditor: Actor;
let parentEditor: Actor;
let miami: CenterScope;
let seouf: CenterScope;

const PASSWORD = "first-pass-1";

beforeAll(async () => {
  fx = await createFixture();
  owner = await makeActor(fx, { role: "owner", username: "owner1" });
  viewer = await makeActor(fx, {
    role: "staff",
    center: "miami",
    username: "mviewer",
    permissions: ["students.view", "parents.view"],
  });
  studentEditor = await makeActor(fx, {
    role: "staff",
    center: "miami",
    username: "sedit",
    permissions: ["students.view", "students.edit"],
  });
  parentEditor = await makeActor(fx, {
    role: "staff",
    center: "miami",
    username: "pedit",
    permissions: ["parents.view", "parents.edit"],
  });
  miami = await testScope(fx, fx.miamiId);
  seouf = await testScope(fx, fx.seoufId);
});

async function failure(p: Promise<unknown>) {
  const err = await p.then(() => null, (e: unknown) => e);
  expect(err).not.toBeNull();
  return err;
}

async function code(p: Promise<unknown>) {
  const err = await failure(p);
  expect(err).toBeInstanceOf(ValidationError);
  return (err as ValidationError).payload.code;
}

async function userOf(id: string) {
  const [row] = await fx.db.select().from(user).where(eq(user.id, id));
  return row;
}

async function studentUserId(id: string): Promise<string> {
  const [row] = await fx.db.select({ userId: students.userId }).from(students).where(eq(students.id, id));
  return row.userId!;
}

function signIn(username: string, password: string) {
  return fx.auth.api.signInUsername({ body: { username, password } });
}

const banOf = async (userId: string) => {
  const u = await userOf(userId);
  return u.banned ? u.banReason : null;
};

/** A student holding card `M-<n>` with a login already made through the service. */
async function studentWithLogin(n: number) {
  const s = await makeStudent(fx, "miami", { code: `M-${String(n).padStart(6, "0")}` });
  await createStudentLogin(fx.db, fx.auth, studentEditor, miami, s.id, { password: PASSWORD });
  return { ...s, userId: await studentUserId(s.id) };
}

describe("createStudentLogin", () => {
  it("createStudentLogin makes username m000123 with role student and the branch's center; signing in works", async () => {
    const s = await makeStudent(fx, "miami", { name: "يوسف أحمد", code: "M-000123" });
    const out = await createStudentLogin(fx.db, fx.auth, studentEditor, miami, s.id, { password: PASSWORD });
    expect(out).toEqual({ username: "m000123" });

    const u = await userOf(await studentUserId(s.id));
    expect(u.username).toBe("m000123");
    expect(u.role).toBe("student");
    expect(u.centerId).toBe(fx.miamiId);
    expect(u.name).toBe("يوسف أحمد");
    expect(u.banned).not.toBe(true);

    const res = await signIn("m000123", PASSWORD);
    expect(res?.user.id).toBe(u.id);

    const [logged] = await fx.db
      .select()
      .from(activityLog)
      .where(and(eq(activityLog.entityId, s.id), eq(activityLog.action, "login.create")));
    expect(logged.details).toEqual({ kind: "student", username: "m000123" });
    expect(JSON.stringify(logged.details)).not.toContain(PASSWORD);

    // A second login for the same student is refused.
    expect(await code(createStudentLogin(fx.db, fx.auth, studentEditor, miami, s.id, { password: PASSWORD }))).toBe(
      "loginExists",
    );
  });

  it("a second student whose username is taken gets m000124_2", async () => {
    // Someone (not staff: staff can't take this shape) already holds the plain name.
    await createAuthUser(fx.auth, {
      username: "m000124",
      password: "secret123",
      name: "قديم",
      role: "student",
      centerId: fx.miamiId,
    });
    const s = await makeStudent(fx, "miami", { code: "M-000124" });
    const out = await createStudentLogin(fx.db, fx.auth, studentEditor, miami, s.id, { password: PASSWORD });
    expect(out).toEqual({ username: "m000124_2" });
    expect((await userOf(await studentUserId(s.id))).username).toBe("m000124_2");
  });

  it("gives usernameTaken once m000125 and m000125_2..m000125_9 are all taken; nothing is linked or left", async () => {
    const taken = ["m000125", ...Array.from({ length: 8 }, (_, i) => `m000125_${i + 2}`)];
    for (const username of taken) {
      await createAuthUser(fx.auth, { username, password: "secret123", name: "قديم", role: "student", centerId: fx.miamiId });
    }
    const s = await makeStudent(fx, "miami", { code: "M-000125" });
    expect(await code(createStudentLogin(fx.db, fx.auth, studentEditor, miami, s.id, { password: PASSWORD }))).toBe(
      "usernameTaken",
    );
    expect(await studentUserId(s.id)).toBeNull();
    const made = await fx.db.select({ username: user.username }).from(user).where(like(user.username, "m000125%"));
    expect(made.map((u) => u.username).sort()).toEqual([...taken].sort());
    const logged = await fx.db
      .select()
      .from(activityLog)
      .where(and(eq(activityLog.entityId, s.id), eq(activityLog.action, "login.create")));
    expect(logged).toEqual([]);
  });

  it("refuses a short password, needs students.edit, and a Seouf student from Miami is not found", async () => {
    const s = await makeStudent(fx, "miami");
    await expect(
      createStudentLogin(fx.db, fx.auth, studentEditor, miami, s.id, { password: "short" }),
    ).rejects.toMatchObject({ fieldErrors: { password: { code: "passwordLength" } } });
    expect(await failure(createStudentLogin(fx.db, fx.auth, viewer, miami, s.id, { password: PASSWORD }))).toBeInstanceOf(
      ForbiddenError,
    );
    expect(
      await failure(createStudentLogin(fx.db, fx.auth, parentEditor, miami, s.id, { password: PASSWORD })),
    ).toBeInstanceOf(ForbiddenError);
    expect(await failure(createStudentLogin(fx.db, fx.auth, owner, seouf, s.id, { password: PASSWORD }))).toBeInstanceOf(
      NotFoundError,
    );
    expect(await studentUserId(s.id)).toBeNull();
  });

  it("an inactive student's new login starts banned as student-inactive", async () => {
    const s = await makeStudent(fx, "miami");
    await setStudentActive(fx.db, owner, miami, s.id, false);
    await createStudentLogin(fx.db, fx.auth, studentEditor, miami, s.id, { password: PASSWORD });
    expect(await banOf(await studentUserId(s.id))).toBe("student-inactive");
  });
});

describe("createParentLogin", () => {
  it("createParentLogin makes m01012345678 with role parent", async () => {
    const p = await makeParent(fx, "miami", { name: "أحمد علي", phone: "01012345678" });
    const out = await createParentLogin(fx.db, fx.auth, parentEditor, miami, p.id, { password: PASSWORD });
    expect(out).toEqual({ username: "m01012345678" });
    const [row] = await fx.db.select({ userId: parents.userId }).from(parents).where(eq(parents.id, p.id));
    const u = await userOf(row.userId!);
    expect(u.username).toBe("m01012345678");
    expect(u.role).toBe("parent");
    expect(u.centerId).toBe(fx.miamiId);
    expect((await signIn("m01012345678", PASSWORD))?.user.id).toBe(u.id);

    // A later phone change does not rename the login.
    await updateParent(fx.db, owner, miami, p.id, { name: "أحمد علي", phone: "01099998888" });
    expect((await userOf(row.userId!)).username).toBe("m01012345678");
  });

  it("needs parents.edit; a Seouf parent from Miami is not found", async () => {
    const p = await makeParent(fx, "seouf", { name: "منى", phone: "01055556666" });
    expect(
      await failure(createParentLogin(fx.db, fx.auth, studentEditor, miami, p.id, { password: PASSWORD })),
    ).toBeInstanceOf(ForbiddenError);
    expect(await failure(createParentLogin(fx.db, fx.auth, owner, miami, p.id, { password: PASSWORD }))).toBeInstanceOf(
      NotFoundError,
    );
  });
});

describe("resetLinkedLoginPassword", () => {
  it("changes the password and signs the login out everywhere; the activity has no password", async () => {
    const s = await studentWithLogin(201);
    await signIn("m000201", PASSWORD);
    expect(await fx.db.select().from(session).where(eq(session.userId, s.userId))).not.toHaveLength(0);

    await resetLinkedLoginPassword(fx.db, fx.auth, studentEditor, miami, "student", s.id, { password: "second-pass-2" });
    expect(await fx.db.select().from(session).where(eq(session.userId, s.userId))).toHaveLength(0);
    await expect(signIn("m000201", PASSWORD)).rejects.toThrow();
    expect((await signIn("m000201", "second-pass-2"))?.user.id).toBe(s.userId);

    const logged = await fx.db
      .select()
      .from(activityLog)
      .where(and(eq(activityLog.entityId, s.id), eq(activityLog.action, "login.password_reset")));
    expect(logged).toHaveLength(1);
    expect(JSON.stringify(logged[0].details)).not.toContain("second-pass-2");
  });

  it("a parent's reset needs parents.edit; no login is noLogin", async () => {
    const p = await makeParent(fx, "miami", { name: "سامي", phone: "01077778888" });
    expect(
      await code(resetLinkedLoginPassword(fx.db, fx.auth, parentEditor, miami, "parent", p.id, { password: PASSWORD })),
    ).toBe("noLogin");
    await createParentLogin(fx.db, fx.auth, parentEditor, miami, p.id, { password: PASSWORD });
    expect(
      await failure(
        resetLinkedLoginPassword(fx.db, fx.auth, studentEditor, miami, "parent", p.id, { password: "another-pass" }),
      ),
    ).toBeInstanceOf(ForbiddenError);
    await resetLinkedLoginPassword(fx.db, fx.auth, parentEditor, miami, "parent", p.id, { password: "another-pass" });
    expect(await signIn("m01077778888", "another-pass")).toBeTruthy();
  });
});

describe("setLinkedLoginActive (R15)", () => {
  it("deleteStudent bans the login (student-deleted); setLinkedLoginActive(true) does not lift that ban", async () => {
    const s = await studentWithLogin(301);
    await deleteStudent(fx.db, owner, miami, s.id);
    expect(await banOf(s.userId)).toBe("student-deleted");
    await setLinkedLoginActive(fx.db, studentEditor, miami, "student", s.id, true);
    expect(await banOf(s.userId)).toBe("student-deleted");
  });

  it("deactivate the login, then the student, then reactivate the student: still deactivated", async () => {
    const s = await studentWithLogin(302);
    await signIn("m000302", PASSWORD);
    await setLinkedLoginActive(fx.db, studentEditor, miami, "student", s.id, false);
    expect(await banOf(s.userId)).toBe("deactivated");
    expect(await fx.db.select().from(session).where(eq(session.userId, s.userId))).toHaveLength(0);
    await setStudentActive(fx.db, owner, miami, s.id, false);
    expect(await banOf(s.userId)).toBe("deactivated");
    await setStudentActive(fx.db, owner, miami, s.id, true);
    expect(await banOf(s.userId)).toBe("deactivated");
    await setLinkedLoginActive(fx.db, studentEditor, miami, "student", s.id, true);
    expect(await banOf(s.userId)).toBeNull();
  });

  it("deactivate the student, then the login, then reactivate the student: still deactivated", async () => {
    const s = await studentWithLogin(303);
    await setStudentActive(fx.db, owner, miami, s.id, false);
    expect(await banOf(s.userId)).toBe("student-inactive");
    await setLinkedLoginActive(fx.db, studentEditor, miami, "student", s.id, false);
    expect(await banOf(s.userId)).toBe("deactivated");
    await setStudentActive(fx.db, owner, miami, s.id, true);
    expect(await banOf(s.userId)).toBe("deactivated");
  });

  it("reactivating the login of an inactive student leaves it banned as student-inactive", async () => {
    const s = await studentWithLogin(304);
    await setLinkedLoginActive(fx.db, studentEditor, miami, "student", s.id, false);
    await setStudentActive(fx.db, owner, miami, s.id, false);
    await setLinkedLoginActive(fx.db, studentEditor, miami, "student", s.id, true);
    expect(await banOf(s.userId)).toBe("student-inactive");
    await setStudentActive(fx.db, owner, miami, s.id, true);
    expect(await banOf(s.userId)).toBeNull();
  });

  it("delete and restore keep a staff deactivation, in either order", async () => {
    const a = await studentWithLogin(305);
    await setLinkedLoginActive(fx.db, studentEditor, miami, "student", a.id, false);
    await deleteStudent(fx.db, owner, miami, a.id);
    expect(await banOf(a.userId)).toBe("deactivated");
    await restoreStudent(fx.db, owner, miami, a.id);
    expect(await banOf(a.userId)).toBe("deactivated");

    const b = await studentWithLogin(306);
    await deleteStudent(fx.db, owner, miami, b.id);
    await setLinkedLoginActive(fx.db, studentEditor, miami, "student", b.id, false);
    expect(await banOf(b.userId)).toBe("deactivated");
    await restoreStudent(fx.db, owner, miami, b.id);
    expect(await banOf(b.userId)).toBe("deactivated");
    await setLinkedLoginActive(fx.db, studentEditor, miami, "student", b.id, true);
    expect(await banOf(b.userId)).toBeNull();
  });

  it("records login.deactivate and login.activate once each; repeating changes nothing", async () => {
    const s = await studentWithLogin(307);
    await setLinkedLoginActive(fx.db, studentEditor, miami, "student", s.id, false);
    await setLinkedLoginActive(fx.db, studentEditor, miami, "student", s.id, false);
    await setLinkedLoginActive(fx.db, studentEditor, miami, "student", s.id, true);
    await setLinkedLoginActive(fx.db, studentEditor, miami, "student", s.id, true);
    const logged = await fx.db
      .select({ action: activityLog.action })
      .from(activityLog)
      .where(
        and(eq(activityLog.entityId, s.id), inArray(activityLog.action, ["login.deactivate", "login.activate"])),
      );
    expect(logged.map((l) => l.action).sort()).toEqual(["login.activate", "login.deactivate"]);
  });

  it("says what it did: changed, then unchanged when repeated", async () => {
    const s = await studentWithLogin(308);
    expect(await setLinkedLoginActive(fx.db, studentEditor, miami, "student", s.id, false)).toBe("changed");
    expect(await setLinkedLoginActive(fx.db, studentEditor, miami, "student", s.id, false)).toBe("unchanged");
    expect(await setLinkedLoginActive(fx.db, studentEditor, miami, "student", s.id, true)).toBe("changed");
    expect(await setLinkedLoginActive(fx.db, studentEditor, miami, "student", s.id, true)).toBe("unchanged");
  });

  it("deactivating a login banned for another reason is bannedElsewhere: the ban stays, nothing is recorded", async () => {
    const s = await studentWithLogin(309);
    await fx.db.update(user).set({ banned: true, banReason: "branch-deleted" }).where(eq(user.id, s.userId));
    expect(await setLinkedLoginActive(fx.db, studentEditor, miami, "student", s.id, false)).toBe("bannedElsewhere");
    expect(await banOf(s.userId)).toBe("branch-deleted");
    // Reactivating never lifts it either.
    expect(await setLinkedLoginActive(fx.db, studentEditor, miami, "student", s.id, true)).toBe("unchanged");
    expect(await banOf(s.userId)).toBe("branch-deleted");
    const logged = await fx.db
      .select()
      .from(activityLog)
      .where(
        and(eq(activityLog.entityId, s.id), inArray(activityLog.action, ["login.deactivate", "login.activate"])),
      );
    expect(logged).toEqual([]);
  });

  it("a parent's login: parents.edit; deactivated, then activated", async () => {
    const p = await makeParent(fx, "miami", { name: "هدى", phone: "01033334444" });
    await createParentLogin(fx.db, fx.auth, parentEditor, miami, p.id, { password: PASSWORD });
    const [row] = await fx.db.select({ userId: parents.userId }).from(parents).where(eq(parents.id, p.id));
    expect(await failure(setLinkedLoginActive(fx.db, studentEditor, miami, "parent", p.id, false))).toBeInstanceOf(
      ForbiddenError,
    );
    await setLinkedLoginActive(fx.db, parentEditor, miami, "parent", p.id, false);
    expect(await banOf(row.userId!)).toBe("deactivated");
    await setLinkedLoginActive(fx.db, parentEditor, miami, "parent", p.id, true);
    expect(await banOf(row.userId!)).toBeNull();
  });
});

describe("isolation", () => {
  it("Seouf ids from Miami → NotFoundError", async () => {
    const s = await makeStudent(fx, "seouf", { code: "S-000401" });
    const p = await makeParent(fx, "seouf", { name: "سعاد", phone: "01044445555" });
    await createStudentLogin(fx.db, fx.auth, owner, seouf, s.id, { password: PASSWORD });
    await createParentLogin(fx.db, fx.auth, owner, seouf, p.id, { password: PASSWORD });

    const calls: Promise<unknown>[] = [
      createStudentLogin(fx.db, fx.auth, owner, miami, s.id, { password: PASSWORD }),
      createParentLogin(fx.db, fx.auth, owner, miami, p.id, { password: PASSWORD }),
      resetLinkedLoginPassword(fx.db, fx.auth, owner, miami, "student", s.id, { password: PASSWORD }),
      resetLinkedLoginPassword(fx.db, fx.auth, owner, miami, "parent", p.id, { password: PASSWORD }),
      setLinkedLoginActive(fx.db, owner, miami, "student", s.id, false),
      setLinkedLoginActive(fx.db, owner, miami, "parent", p.id, false),
    ];
    for (const call of calls) expect(await failure(call)).toBeInstanceOf(NotFoundError);
    expect(await banOf(await studentUserId(s.id))).toBeNull();
  });
});
