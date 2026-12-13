import { and, eq } from "drizzle-orm";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { activityLog, permissionSets, session, user } from "@/db/schema";
import { ForbiddenError, NotFoundError, ValidationError } from "@/lib/errors";
import { isReservedAccountUsername, isValidUsername } from "@/lib/roles";
import type { Actor } from "@/server/actor";
import { loadActor } from "@/server/actor";
import {
  createAccount,
  getAccount,
  listAccounts,
  resetAccountPassword,
  setAccountActive,
  setAccountPermissionSet,
  updateAccount,
} from "@/server/accounts";
import { createAuthUser } from "@/server/auth-users";
import { attemptSignIn } from "@/server/sign-in";
import { createFixture, makeActor, makePermissionSet, type Fixture } from "../helpers/fixtures";
import { testScope } from "../helpers/scope";

let fx: Fixture;
let owner: Actor;
let miamiManager: Actor;
let miamiStaff: Actor;
let seoufStaff: Actor;
let staffManager: Actor;
let heavyStaff: Actor;
let roomsStaff: Actor;
let viewerStaff: Actor;
/** Miami {attendance.add}: within staffManager's cells. */
let attendanceSet: string;
/** Miami {payments.add}: beyond staffManager's cells. */
let paymentsSet: string;
/** Seouf {attendance.add}. */
let seoufSet: string;

/** The error's code, or `<code>:<field code>` when it names a field `permissionSetId`. */
async function setCodeOf(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (e) {
    if (e instanceof ValidationError && e.fieldErrors?.permissionSetId) {
      return `${e.payload.code}:${e.fieldErrors.permissionSetId.code}`;
    }
    if (e instanceof ForbiddenError || e instanceof ValidationError) return e.payload.code;
    if (e instanceof NotFoundError) return "notFound";
    throw e;
  }
  return "ok";
}

async function codeOf(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (e) {
    if (e instanceof ForbiddenError || e instanceof ValidationError) return e.payload.code;
    if (e instanceof NotFoundError) return "notFound";
    throw e;
  }
  return "ok";
}

async function sessionCount(userId: string): Promise<number> {
  return (await fx.db.select().from(session).where(eq(session.userId, userId))).length;
}

async function signIn(username: string, password: string) {
  return fx.auth.api.signInUsername({ body: { username, password }, returnHeaders: true });
}

beforeAll(async () => {
  fx = await createFixture();
  miamiManager = await makeActor(fx, { role: "manager", center: "miami", username: "mgr.miami" });
  miamiStaff = await makeActor(fx, {
    role: "staff",
    center: "miami",
    username: "staff.miami",
    permissions: ["attendance.add"],
  });
  seoufStaff = await makeActor(fx, { role: "staff", center: "seouf", username: "staff.seouf" });
  staffManager = await makeActor(fx, {
    role: "staff",
    center: "miami",
    username: "staff.admin",
    permissions: ["staff.view", "staff.add", "staff.edit", "attendance.add"],
  });
  heavyStaff = await makeActor(fx, {
    role: "staff",
    center: "miami",
    username: "staff.heavy",
    permissions: ["payments.add"],
  });
  roomsStaff = await makeActor(fx, {
    role: "staff",
    center: "miami",
    username: "staff.rooms",
    permissions: ["rooms.view", "rooms.delete"],
  });
  viewerStaff = await makeActor(fx, {
    role: "staff",
    center: "miami",
    username: "staff.viewer",
    permissions: ["staff.view"],
  });
  attendanceSet = await makePermissionSet(fx, {
    center: "miami",
    name: "attendance",
    permissions: ["attendance.add"],
  });
  paymentsSet = await makePermissionSet(fx, { center: "miami", name: "payments", permissions: ["payments.add"] });
  seoufSet = await makePermissionSet(fx, { center: "seouf", name: "seouf", permissions: ["attendance.add"] });
});

async function userRow(id: string) {
  const [row] = await fx.db.select().from(user).where(eq(user.id, id));
  return row;
}

describe("owner creation", () => {
  it("the developer creates an owner with no branch, recording one activity row", async () => {
    const all = await testScope(fx, "all");
    const { id } = await createAccount(fx.db, fx.auth, fx.developer, all, {
      name: "The Owner",
      email: "the.owner@saqr.com",
      password: "password-1",
      role: "owner",
    });
    const row = await userRow(id);
    expect(row.centerId).toBeNull();
    expect(row.role).toBe("owner");
    expect(row.permissionSetId).toBeNull();
    owner = (await loadActor(fx.db, id))!;
    const activity = await fx.db.select().from(activityLog).where(eq(activityLog.entityId, id));
    expect(activity).toHaveLength(1);
    expect(activity[0]).toMatchObject({
      action: "account.create",
      entity: "account",
      userId: fx.developer.userId,
      centerId: null,
    });
    expect(activity[0].details).toEqual({ role: "owner", email: "the.owner@saqr.com", username: "the.owner" });
  });

  it("an owner created from a branch's scope still gets no branch", async () => {
    const miami = await testScope(fx, fx.miamiId);
    const { id } = await createAccount(fx.db, fx.auth, fx.developer, miami, {
      name: "Branch-side Owner",
      email: "branch.side.owner@saqr.com",
      password: "password-1",
      role: "owner",
    });
    expect((await userRow(id)).centerId).toBeNull();
    // A permission set is a staff thing; an owner never holds one.
    expect(
      await codeOf(
        createAccount(fx.db, fx.auth, fx.developer, miami, {
          name: "x",
          email: "owner.with.set@saqr.com",
          password: "password-1",
          role: "owner",
          permissionSetId: attendanceSet,
        }),
      ),
    ).toBe("permissionsStaffOnly");
  });

  it("an owner creates another owner; several owners exist at once and each can sign in", async () => {
    const all = await testScope(fx, "all");
    const { id } = await createAccount(fx.db, fx.auth, owner, all, {
      name: "Second Owner",
      email: "second.owner@saqr.com",
      password: "password-2",
      role: "owner",
    });
    const second = await loadActor(fx.db, id);
    expect(second).toMatchObject({ role: "owner", centerId: null });
    const owners = await fx.db.select().from(user).where(eq(user.role, "owner"));
    expect(owners.length).toBeGreaterThanOrEqual(3);
    expect(owners.every((o) => o.centerId === null)).toBe(true);
    const activity = await fx.db.select().from(activityLog).where(eq(activityLog.entityId, id));
    expect(activity).toHaveLength(1);
    expect(activity[0]).toMatchObject({ action: "account.create", userId: owner.userId, centerId: null });
    // Both owners list each other.
    const rows = await listAccounts(fx.db, second!, all, { role: "owner" });
    expect(rows.map((r) => r.id)).toEqual(expect.arrayContaining([owner.userId, id]));
  });

  it("a manager or staff member can't create an owner, in any scope", async () => {
    const miami = await testScope(fx, fx.miamiId);
    const before = (await fx.db.select().from(user)).length;
    for (const actor of [miamiManager, staffManager]) {
      expect(
        await codeOf(
          createAccount(fx.db, fx.auth, actor, miami, {
            name: "Sneaky",
            email: `sneaky.${actor.role}@saqr.com`,
            password: "password-1",
            role: "owner",
          }),
        ),
        actor.role,
      ).toBe("forbidden");
    }
    expect((await fx.db.select().from(user)).length).toBe(before);
  });
});

describe("managing owners", () => {
  let other: Actor;

  beforeAll(async () => {
    const all = await testScope(fx, "all");
    const { id } = await createAccount(fx.db, fx.auth, fx.developer, all, {
      name: "Other Owner",
      email: "other.owner@saqr.com",
      password: "password-1",
      role: "owner",
    });
    other = (await loadActor(fx.db, id))!;
  });

  it("an owner sees another owner but can't manage them", async () => {
    const all = await testScope(fx, "all");
    const rows = await listAccounts(fx.db, owner, all, { role: "owner" });
    expect(rows.find((r) => r.id === other.userId)?.manageable).toBe(false);
    expect((await getAccount(fx.db, owner, all, other.userId)).manageable).toBe(false);
  });

  it("an owner can't edit, reset or deactivate another owner", async () => {
    const all = await testScope(fx, "all");
    expect(await codeOf(updateAccount(fx.db, owner, all, other.userId, { name: "Taken over" }))).toBe("forbidden");
    expect(
      await codeOf(
        updateAccount(fx.db, owner, all, other.userId, { name: "Other Owner", email: "grab.owner@saqr.com" }),
      ),
    ).toBe("forbidden");
    expect(
      await codeOf(resetAccountPassword(fx.db, fx.auth, owner, all, other.userId, { password: "locked-out-1" })),
    ).toBe("forbidden");
    expect(await codeOf(setAccountActive(fx.db, fx.auth, owner, all, other.userId, false))).toBe("forbidden");
    const row = await userRow(other.userId);
    expect(row).toMatchObject({ name: "Other Owner", email: "other.owner@saqr.com", banned: false });
    expect((await signIn("other.owner", "password-1")).response.user.id).toBe(other.userId);
  });

  it("the developer edits, resets, deactivates and reactivates an owner", async () => {
    const all = await testScope(fx, "all");
    expect((await getAccount(fx.db, fx.developer, all, other.userId)).manageable).toBe(true);
    await updateAccount(fx.db, fx.developer, all, other.userId, { name: "Renamed Owner", phone: "01112345678" });
    expect(await userRow(other.userId)).toMatchObject({ name: "Renamed Owner", phone: "01112345678", centerId: null });
    await resetAccountPassword(fx.db, fx.auth, fx.developer, all, other.userId, { password: "fresh-pass-1" });
    expect((await signIn("other.owner", "fresh-pass-1")).response.user.id).toBe(other.userId);
    await setAccountActive(fx.db, fx.auth, fx.developer, all, other.userId, false);
    expect((await userRow(other.userId)).banned).toBe(true);
    expect(await sessionCount(other.userId)).toBe(0);
    await setAccountActive(fx.db, fx.auth, fx.developer, all, other.userId, true);
    expect((await userRow(other.userId)).banned).toBe(false);
  });

  it("an owner can't become another role, nor anyone become an owner, through an edit", async () => {
    const all = await testScope(fx, "all");
    const miami = await testScope(fx, fx.miamiId);
    expect(
      await codeOf(updateAccount(fx.db, fx.developer, all, other.userId, { name: "x", role: "manager" })),
    ).toBe("forbidden");
    expect(
      await codeOf(updateAccount(fx.db, owner, miami, miamiManager.userId, { name: "x", role: "owner" })),
    ).toBe("forbidden");
  });
});

describe("visibility", () => {
  it("the owner never sees the developer", async () => {
    const all = await testScope(fx, "all");
    const rows = await listAccounts(fx.db, owner, all, {});
    expect(rows.some((r) => r.id === fx.developer.userId)).toBe(false);
    expect(rows.some((r) => r.id === miamiManager.userId)).toBe(true);
    await expect(getAccount(fx.db, owner, all, fx.developer.userId)).rejects.toBeInstanceOf(
      NotFoundError,
    );
  });

  it("the developer's list holds the owner but not the developer", async () => {
    const all = await testScope(fx, "all");
    const rows = await listAccounts(fx.db, fx.developer, all, {});
    expect(rows.some((r) => r.id === fx.developer.userId)).toBe(false);
    expect(rows.some((r) => r.id === owner.userId && r.centerId === null)).toBe(true);
  });

  it("a Miami manager sees no Seouf account", async () => {
    const miami = await testScope(fx, fx.miamiId);
    const rows = await listAccounts(fx.db, miamiManager, miami, {});
    expect(rows.some((r) => r.id === seoufStaff.userId)).toBe(false);
    expect(rows.some((r) => r.id === miamiStaff.userId)).toBe(true);
    await expect(
      getAccount(fx.db, miamiManager, miami, seoufStaff.userId),
    ).rejects.toBeInstanceOf(NotFoundError);
  });

  it("filters by role, status and q", async () => {
    const all = await testScope(fx, "all");
    const managers = await listAccounts(fx.db, owner, all, { role: "manager" });
    expect(managers.every((r) => r.role === "manager")).toBe(true);
    const q = await listAccounts(fx.db, owner, all, { q: "STAFF.MIA" });
    expect(q.map((r) => r.id)).toEqual([miamiStaff.userId]);
    const inactive = await listAccounts(fx.db, owner, all, { status: "inactive" });
    expect(inactive).toEqual([]);
  });

  it("getAccount returns the set and its cells", async () => {
    const miami = await testScope(fx, fx.miamiId);
    const a = await getAccount(fx.db, miamiManager, miami, miamiStaff.userId);
    expect(a.permissions).toEqual(["attendance.add"]);
    expect(a.permissionSet).toMatchObject({ name: "set-staff.miami", nameEn: null });
    expect(a.manageable).toBe(true);
  });

  it("listAccounts rows carry the set's name; non-staff rows have none", async () => {
    const miami = await testScope(fx, fx.miamiId);
    const rows = await listAccounts(fx.db, miamiManager, miami, {});
    expect(rows.find((r) => r.id === staffManager.userId)!.permissionSet?.name).toBe("set-staff.admin");
    expect(rows.find((r) => r.id === miamiManager.userId)!.permissionSet).toBeNull();
  });

  it("staff with only staff.view can list and open, but not change", async () => {
    const miami = await testScope(fx, fx.miamiId);
    const rows = await listAccounts(fx.db, viewerStaff, miami, {});
    expect(rows.some((r) => r.id === miamiStaff.userId)).toBe(true);
    const a = await getAccount(fx.db, viewerStaff, miami, miamiStaff.userId);
    expect(a.permissionSet?.name).toBe("set-staff.miami");
    expect(a.manageable).toBe(false);
    await expect(
      updateAccount(fx.db, viewerStaff, miami, miamiStaff.userId, { name: "x" }),
    ).rejects.toBeInstanceOf(ForbiddenError);
    await expect(
      setAccountPermissionSet(fx.db, viewerStaff, miami, miamiStaff.userId, attendanceSet),
    ).rejects.toBeInstanceOf(ForbiddenError);
  });

  it("staff without staff.view can't list", async () => {
    const miami = await testScope(fx, fx.miamiId);
    await expect(listAccounts(fx.db, miamiStaff, miami, {})).rejects.toBeInstanceOf(
      ForbiddenError,
    );
  });
});

describe("privilege escalation", () => {
  it("staff with staff.add cannot give a set granting more than they hold", async () => {
    const miami = await testScope(fx, fx.miamiId);
    expect(
      await setCodeOf(
        createAccount(fx.db, fx.auth, staffManager, miami, {
          name: "n",
          email: "esc.one@saqr.com",
          password: "password-1",
          role: "staff",
          permissionSetId: paymentsSet,
        }),
      ),
    ).toBe("cannotGrant");
    const [none] = await fx.db.select().from(user).where(eq(user.email, "esc.one@saqr.com"));
    expect(none).toBeUndefined();
  });

  it("staff with staff.add can give a set within what they hold", async () => {
    const miami = await testScope(fx, fx.miamiId);
    const { id } = await createAccount(fx.db, fx.auth, staffManager, miami, {
      name: "n",
      email: "esc.two@saqr.com",
      password: "password-1",
      role: "staff",
      permissionSetId: attendanceSet,
    });
    expect((await userRow(id)).permissionSetId).toBe(attendanceSet);
    const a = await getAccount(fx.db, miamiManager, miami, id);
    expect(a.permissionSet?.name).toBe("attendance");
    expect(a.permissions).toEqual(["attendance.add"]);
  });

  it("a set of another branch is notInBranch, and no user is created", async () => {
    const miami = await testScope(fx, fx.miamiId);
    expect(
      await setCodeOf(
        createAccount(fx.db, fx.auth, miamiManager, miami, {
          name: "n",
          email: "esc.seouf@saqr.com",
          password: "password-1",
          role: "staff",
          permissionSetId: seoufSet,
        }),
      ),
    ).toBe("notInBranch:notInBranch");
    const [none] = await fx.db.select().from(user).where(eq(user.email, "esc.seouf@saqr.com"));
    expect(none).toBeUndefined();
  });

  it("cannot create a manager", async () => {
    const miami = await testScope(fx, fx.miamiId);
    expect(
      await codeOf(
        createAccount(fx.db, fx.auth, staffManager, miami, {
          name: "n",
          email: "esc.mgr@saqr.com",
          password: "password-1",
          role: "manager",
        }),
      ),
    ).toBe("forbidden");
  });

  it("cannot reset a manager's password or that of staff with permissions they lack", async () => {
    const miami = await testScope(fx, fx.miamiId);
    const input = { password: "new-password-1" };
    await expect(
      resetAccountPassword(fx.db, fx.auth, staffManager, miami, miamiManager.userId, input),
    ).rejects.toBeInstanceOf(ForbiddenError);
    await expect(
      resetAccountPassword(fx.db, fx.auth, staffManager, miami, heavyStaff.userId, input),
    ).rejects.toBeInstanceOf(ForbiddenError);
  });

  it("cannot give a colleague a set beyond their own", async () => {
    const miami = await testScope(fx, fx.miamiId);
    expect(
      await setCodeOf(setAccountPermissionSet(fx.db, staffManager, miami, miamiStaff.userId, paymentsSet)),
    ).toBe("cannotGrant");
    expect(
      await setCodeOf(setAccountPermissionSet(fx.db, staffManager, miami, miamiStaff.userId, seoufSet)),
    ).toBe("notInBranch:notInBranch");
    expect(await setCodeOf(setAccountPermissionSet(fx.db, staffManager, miami, miamiStaff.userId, null))).toBe(
      "required:required",
    );
    expect((await userRow(miamiStaff.userId)).permissionSetId).not.toBe(paymentsSet);
  });

  it("cannot reassign a colleague whose current set holds more, even to a smaller set", async () => {
    const miami = await testScope(fx, fx.miamiId);
    expect(
      await setCodeOf(setAccountPermissionSet(fx.db, staffManager, miami, roomsStaff.userId, attendanceSet)),
    ).toBe("forbidden");
    expect(
      await setCodeOf(setAccountPermissionSet(fx.db, staffManager, miami, heavyStaff.userId, attendanceSet)),
    ).toBe("forbidden");
    expect((await userRow(roomsStaff.userId)).permissionSetId).not.toBe(attendanceSet);
  });

  it("cannot change a manager, deactivate a manager or edit themselves", async () => {
    const miami = await testScope(fx, fx.miamiId);
    await expect(
      updateAccount(fx.db, staffManager, miami, miamiManager.userId, { name: "x", role: "staff" }),
    ).rejects.toBeInstanceOf(ForbiddenError);
    await expect(
      setAccountActive(fx.db, fx.auth, staffManager, miami, miamiManager.userId, false),
    ).rejects.toBeInstanceOf(ForbiddenError);
    await expect(
      setAccountActive(fx.db, fx.auth, staffManager, miami, staffManager.userId, false),
    ).rejects.toBeInstanceOf(ForbiddenError);
  });

  it("a manager cannot reach another branch or another manager", async () => {
    const miami = await testScope(fx, fx.miamiId);
    await expect(
      resetAccountPassword(fx.db, fx.auth, miamiManager, miami, seoufStaff.userId, {
        password: "new-password-1",
      }),
    ).rejects.toBeInstanceOf(NotFoundError);
  });

  it("a manager can't promote staff to manager", async () => {
    const miami = await testScope(fx, fx.miamiId);
    expect(
      await codeOf(
        updateAccount(fx.db, miamiManager, miami, miamiStaff.userId, { name: "x", role: "manager" }),
      ),
    ).toBe("forbidden");
  });
});

describe("validation", () => {
  it("staff need a set", async () => {
    const miami = await testScope(fx, fx.miamiId);
    for (const permissionSetId of [undefined, null, ""]) {
      expect(
        await setCodeOf(
          createAccount(fx.db, fx.auth, miamiManager, miami, {
            name: "n",
            email: "val.one@saqr.com",
            password: "password-1",
            role: "staff",
            permissionSetId,
          }),
        ),
      ).toBe("required:required");
    }
    const [none] = await fx.db.select().from(user).where(eq(user.email, "val.one@saqr.com"));
    expect(none).toBeUndefined();
  });

  it("a set on a non-staff role", async () => {
    const miami = await testScope(fx, fx.miamiId);
    expect(
      await codeOf(
        createAccount(fx.db, fx.auth, owner, miami, {
          name: "n",
          email: "val.two@saqr.com",
          password: "password-1",
          role: "manager",
          permissionSetId: attendanceSet,
        }),
      ),
    ).toBe("permissionsStaffOnly");
  });

  it("password length and email format", async () => {
    const miami = await testScope(fx, fx.miamiId);
    await expect(
      createAccount(fx.db, fx.auth, miamiManager, miami, {
        name: "n",
        email: "val.three@saqr.com",
        password: "short",
        role: "staff",
        permissionSetId: attendanceSet,
      }),
    ).rejects.toMatchObject({ fieldErrors: { password: { code: "passwordLength" } } });
    for (const email of ["no spaces!@saqr.com", "esraa", "esraa@", "@saqr.com", "a@b@saqr.com", "staff.x@users.saqr.local"]) {
      await expect(
        createAccount(fx.db, fx.auth, miamiManager, miami, {
          name: "n",
          email,
          password: "password-1",
          role: "staff",
          permissionSetId: attendanceSet,
        }),
        email,
      ).rejects.toMatchObject({ fieldErrors: { email: { code: "emailFormat" } } });
    }
    for (const email of [undefined, "", "   "]) {
      await expect(
        createAccount(fx.db, fx.auth, miamiManager, miami, {
          name: "n",
          email,
          password: "password-1",
          role: "staff",
          permissionSetId: attendanceSet,
        }),
      ).rejects.toMatchObject({ fieldErrors: { email: { code: "required" } } });
    }
    await expect(
      createAccount(fx.db, fx.auth, miamiManager, miami, {
        name: "n",
        email: `${"x".repeat(64)}@${"d".repeat(190)}.com`,
        password: "password-1",
        role: "staff",
        permissionSetId: attendanceSet,
      }),
    ).rejects.toMatchObject({ fieldErrors: { email: { code: "tooLong", params: { max: 254 } } } });
  });

  it("creating in all scope asks for a branch", async () => {
    const all = await testScope(fx, "all");
    expect(
      await codeOf(
        createAccount(fx.db, fx.auth, owner, all, {
          name: "n",
          email: "val.four@saqr.com",
          password: "password-1",
          role: "staff",
          permissionSetId: attendanceSet,
        }),
      ),
    ).toBe("chooseBranch");
  });

  it("normalizes the email and refuses a case-variant duplicate on the email field", async () => {
    const miami = await testScope(fx, fx.miamiId);
    const { id } = await createAccount(fx.db, fx.auth, miamiManager, miami, {
      name: "New",
      email: "  New.User@Saqr.COM ",
      password: "password-1",
      role: "staff",
      permissionSetId: attendanceSet,
      phone: "٠١٠١٢٣٤٥٦٧٨",
    });
    const [row] = await fx.db.select().from(user).where(eq(user.id, id));
    expect(row.email).toBe("new.user@saqr.com");
    expect(row.username).toBe("new.user");
    expect(row.phone).toBe("01012345678");
    const before = (await fx.db.select().from(user)).length;
    await expect(
      createAccount(fx.db, fx.auth, miamiManager, miami, {
        name: "Again",
        email: "NEW.user@saqr.com",
        password: "password-1",
        role: "staff",
        permissionSetId: attendanceSet,
      }),
    ).rejects.toMatchObject({ payload: { code: "emailTaken" }, fieldErrors: { email: { code: "emailTaken" } } });
    expect((await fx.db.select().from(user)).length).toBe(before);
  });

  it("an email whose local part looks like a student or parent login gets a non-reserved username", async () => {
    const miami = await testScope(fx, fx.miamiId);
    for (const email of ["m000123@saqr.com", "m01012345678_2@saqr.com"]) {
      const { id } = await createAccount(fx.db, fx.auth, miamiManager, miami, {
        name: "Look-alike",
        email,
        password: "password-1",
        role: "staff",
        permissionSetId: attendanceSet,
      });
      const row = await userRow(id);
      expect(row.email).toBe(email);
      expect(isReservedAccountUsername(row.username), row.username).toBe(false);
      expect(isValidUsername(row.username), row.username).toBe(true);
    }
  });

  it("records activity without a password", async () => {
    const rows = await fx.db.select().from(activityLog).where(eq(activityLog.action, "account.create"));
    expect(rows.length).toBeGreaterThan(0);
    expect(JSON.stringify(rows)).not.toContain("password-1");
    expect(rows[0].details).toHaveProperty("role");
    expect(rows[0].details).toHaveProperty("email");
    expect(rows[0].details).toHaveProperty("username");
    const staffRow = rows.find((r) => (r.details as { username?: string }).username === "esc.two")!;
    expect(staffRow.details).toEqual({
      role: "staff",
      email: "esc.two@saqr.com",
      username: "esc.two",
      set: "attendance",
    });
    const ownerRow = rows.find((r) => (r.details as { role?: string }).role === "owner")!;
    expect(ownerRow.details).not.toHaveProperty("set");
  });
});

describe("password reset", () => {
  it("revokes sessions, changes the password", async () => {
    const miami = await testScope(fx, fx.miamiId);
    const { id } = await createAccount(fx.db, fx.auth, miamiManager, miami, {
      name: "Reset Me",
      email: "reset.me@saqr.com",
      password: "old-password-1",
      role: "staff",
      permissionSetId: attendanceSet,
    });
    await signIn("reset.me", "old-password-1");
    expect(await sessionCount(id)).toBe(1);

    await resetAccountPassword(fx.db, fx.auth, miamiManager, miami, id, {
      password: "brand-new-pass",
    });
    expect(await sessionCount(id)).toBe(0);
    await expect(signIn("reset.me", "old-password-1")).rejects.toBeDefined();
    const ok = await signIn("reset.me", "brand-new-pass");
    expect(ok.response.user.id).toBe(id);

    const logs = await fx.db
      .select()
      .from(activityLog)
      .where(and(eq(activityLog.action, "account.password_reset"), eq(activityLog.entityId, id)));
    expect(logs.length).toBe(1);
    expect(JSON.stringify(logs)).not.toContain("brand-new-pass");
  });

  it("rejects a short password", async () => {
    const miami = await testScope(fx, fx.miamiId);
    await expect(
      resetAccountPassword(fx.db, fx.auth, miamiManager, miami, miamiStaff.userId, {
        password: "short",
      }),
    ).rejects.toBeInstanceOf(ValidationError);
  });

  it("nobody resets the developer here", async () => {
    const all = await testScope(fx, "all");
    await expect(
      resetAccountPassword(fx.db, fx.auth, owner, all, fx.developer.userId, {
        password: "password-1",
      }),
    ).rejects.toBeInstanceOf(NotFoundError);
    await expect(
      resetAccountPassword(fx.db, fx.auth, fx.developer, all, fx.developer.userId, {
        password: "password-1",
      }),
    ).rejects.toBeInstanceOf(ForbiddenError);
  });
});

describe("activate and deactivate", () => {
  it("deactivating locks the account and ends sessions; activating restores it", async () => {
    const miami = await testScope(fx, fx.miamiId);
    const target = await makeActor(fx, { role: "staff", center: "miami", username: "toggle.me" });
    await signIn("toggle.me", "secret123");
    expect(await sessionCount(target.userId)).toBe(1);

    await setAccountActive(fx.db, fx.auth, miamiManager, miami, target.userId, false);
    expect(await loadActor(fx.db, target.userId)).toBeNull();
    expect(await sessionCount(target.userId)).toBe(0);
    const [banned] = await fx.db.select().from(user).where(eq(user.id, target.userId));
    expect(banned.banReason).toBe("deactivated");
    const inactive = await listAccounts(fx.db, miamiManager, miami, { status: "inactive" });
    expect(inactive.map((r) => r.id)).toContain(target.userId);

    await setAccountActive(fx.db, fx.auth, miamiManager, miami, target.userId, true);
    expect(await loadActor(fx.db, target.userId)).not.toBeNull();
    const [back] = await fx.db.select().from(user).where(eq(user.id, target.userId));
    expect(back.banned).toBe(false);
    expect(back.banReason).toBeNull();

    const actions = (await fx.db.select().from(activityLog)).map((r) => r.action);
    expect(actions).toContain("account.deactivate");
    expect(actions).toContain("account.activate");
  });

  it("a branch-deleted ban survives activate", async () => {
    const miami = await testScope(fx, fx.miamiId);
    const target = await makeActor(fx, { role: "staff", center: "miami", username: "bd.ban" });
    await fx.db
      .update(user)
      .set({ banned: true, banReason: "branch-deleted", banExpires: null })
      .where(eq(user.id, target.userId));
    await setAccountActive(fx.db, fx.auth, miamiManager, miami, target.userId, true);
    const [row] = await fx.db.select().from(user).where(eq(user.id, target.userId));
    expect(row.banned).toBe(true);
    expect(row.banReason).toBe("branch-deleted");
  });

  it("the developer cannot deactivate themselves; the owner cannot see the developer", async () => {
    const all = await testScope(fx, "all");
    await expect(
      setAccountActive(fx.db, fx.auth, fx.developer, all, fx.developer.userId, false),
    ).rejects.toBeInstanceOf(ForbiddenError);
    await expect(
      setAccountActive(fx.db, fx.auth, owner, all, fx.developer.userId, false),
    ).rejects.toBeInstanceOf(NotFoundError);
    expect(await loadActor(fx.db, fx.developer.userId)).not.toBeNull();
  });
});

describe("updates and permission sets", () => {
  it("staff to manager drops the set; manager to staff starts with none", async () => {
    const miami = await testScope(fx, fx.miamiId);
    const { id } = await createAccount(fx.db, fx.auth, owner, miami, {
      name: "Promote",
      email: "promote.me@saqr.com",
      password: "password-1",
      role: "staff",
      permissionSetId: attendanceSet,
    });
    expect((await userRow(id)).permissionSetId).toBe(attendanceSet);
    await updateAccount(fx.db, owner, miami, id, { name: "Promoted", role: "manager" });
    const row = await userRow(id);
    expect(row.role).toBe("manager");
    expect(row.name).toBe("Promoted");
    expect(row.permissionSetId).toBeNull();

    await updateAccount(fx.db, owner, miami, id, { name: "Promoted", role: "staff" });
    expect((await userRow(id)).role).toBe("staff");
    const a = await getAccount(fx.db, owner, miami, id);
    expect(a.permissionSet).toBeNull();
    expect(a.permissions).toEqual([]);
  });

  it("only manager and staff change role", async () => {
    const all = await testScope(fx, "all");
    expect(
      await codeOf(updateAccount(fx.db, fx.developer, all, owner.userId, { name: "x", role: "staff" })),
    ).toBe("forbidden");
  });

  it("updates name and phone", async () => {
    const miami = await testScope(fx, fx.miamiId);
    await updateAccount(fx.db, miamiManager, miami, miamiStaff.userId, {
      name: "Renamed",
      phone: "01212345678",
    });
    const [row] = await fx.db.select().from(user).where(eq(user.id, miamiStaff.userId));
    expect(row.name).toBe("Renamed");
    expect(row.phone).toBe("01212345678");
    expect(row.role).toBe("staff");
  });

  it("a manager reassigns a set the staff giver couldn't, and it's logged", async () => {
    const miami = await testScope(fx, fx.miamiId);
    await setAccountPermissionSet(fx.db, miamiManager, miami, roomsStaff.userId, attendanceSet);
    expect((await userRow(roomsStaff.userId)).permissionSetId).toBe(attendanceSet);
    const a = await getAccount(fx.db, miamiManager, miami, roomsStaff.userId);
    expect(a.permissionSet?.name).toBe("attendance");
    expect(a.permissions).toEqual(["attendance.add"]);
    const logs = await fx.db
      .select()
      .from(activityLog)
      .where(eq(activityLog.action, "account.permission_set"));
    const log = logs.find((l) => l.entityId === roomsStaff.userId)!;
    expect(log.details).toEqual({ username: "staff.rooms", set: "attendance" });
    expect(log.centerId).toBe(fx.miamiId);
  });

  it("a staff giver reassigns a colleague within their own cells", async () => {
    const miami = await testScope(fx, fx.miamiId);
    await setAccountPermissionSet(fx.db, staffManager, miami, miamiStaff.userId, attendanceSet);
    expect((await userRow(miamiStaff.userId)).permissionSetId).toBe(attendanceSet);
  });

  it("only staff hold a set; an unknown id is notInBranch", async () => {
    const miami = await testScope(fx, fx.miamiId);
    expect(
      await codeOf(setAccountPermissionSet(fx.db, owner, miami, miamiManager.userId, attendanceSet)),
    ).toBe("permissionsStaffOnly");
    expect(
      await setCodeOf(setAccountPermissionSet(fx.db, miamiManager, miami, miamiStaff.userId, "nope")),
    ).toBe("notInBranch:notInBranch");
  });

  it("refuses the reassign when the colleague's current set gains a cell after the check", async () => {
    const miami = await testScope(fx, fx.miamiId);
    const raceSet = await makePermissionSet(fx, {
      center: "miami",
      name: "race",
      permissions: ["attendance.add"],
    });
    const colleague = await makeActor(fx, {
      role: "staff",
      center: "miami",
      username: "staff.race",
      permissionSetId: raceSet,
    });
    // `loadManageable` has judged the colleague on {attendance.add}; a manager then adds a
    // cell the giver lacks, just before the write transaction starts.
    const realTransaction = fx.db.transaction.bind(fx.db);
    const spy = vi.spyOn(fx.db, "transaction").mockImplementationOnce((async (...args: Parameters<typeof realTransaction>) => {
      await fx.db
        .update(permissionSets)
        .set({ permissions: ["attendance.add", "payments.add"] })
        .where(eq(permissionSets.id, raceSet));
      return realTransaction(...args);
    }) as typeof fx.db.transaction);
    try {
      expect(
        await setCodeOf(setAccountPermissionSet(fx.db, staffManager, miami, colleague.userId, attendanceSet)),
      ).toBe("forbidden");
      expect(spy).toHaveBeenCalledTimes(1);
    } finally {
      spy.mockRestore();
    }
    expect((await userRow(colleague.userId)).permissionSetId).toBe(raceSet);
  });
});

describe("email accounts", () => {
  const create = async (email: string, actor = miamiManager) =>
    createAccount(fx.db, fx.auth, actor, await testScope(fx, fx.miamiId), {
      name: `Name ${email}`,
      email,
      password: "password-1",
      role: "staff",
      permissionSetId: attendanceSet,
    });

  it("creates the account with the email and a hidden username from its local part", async () => {
    const { id } = await create("Esraa@Saqr.com");
    const row = await userRow(id);
    expect(row.email).toBe("esraa@saqr.com");
    expect(row.username).toBe("esraa");
    const miami = await testScope(fx, fx.miamiId);
    const a = await getAccount(fx.db, miamiManager, miami, id);
    expect(a.email).toBe("esraa@saqr.com");
  });

  it("the same local part on another domain gets the next free username", async () => {
    const second = await userRow((await create("esraa@other.com")).id);
    const third = await userRow((await create("ESRAA@third.com")).id);
    expect(second.username).toBe("esraa2");
    expect(third.username).toBe("esraa3");
  });

  it("skips a username taken by an existing (username-made) account", async () => {
    await makeActor(fx, { role: "staff", center: "miami", username: "hoda" });
    const row = await userRow((await create("hoda@saqr.com")).id);
    expect(row.username).toBe("hoda2");
    expect(row.email).toBe("hoda@saqr.com");
  });

  it("moves on when the username is taken between the check and the insert", async () => {
    const real = fx.auth.api.createUser;
    const spy = vi.spyOn(fx.auth.api, "createUser").mockImplementationOnce((async (
      args: Parameters<typeof real>[0],
    ) => {
      // Another desk takes "race.user" just before this insert.
      await createAuthUser(fx.auth, {
        username: "race.user",
        password: "password-1",
        name: "Other desk",
        role: "staff",
        centerId: fx.miamiId,
      });
      return real(args);
    }) as typeof real);
    try {
      const row = await userRow((await create("race.user@saqr.com")).id);
      expect(row.username).toBe("race.user2");
      expect(row.email).toBe("race.user@saqr.com");
      // The lost insert, the other desk's own insert inside it, then the retry.
      expect(spy).toHaveBeenCalledTimes(3);
    } finally {
      spy.mockRestore();
    }
  });

  it("an email taken between the check and the insert is emailTaken on the email field", async () => {
    const real = fx.auth.api.createUser;
    const spy = vi.spyOn(fx.auth.api, "createUser").mockImplementationOnce((async (
      args: Parameters<typeof real>[0],
    ) => {
      await createAuthUser(fx.auth, {
        username: "other.desk",
        email: "late@saqr.com",
        password: "password-1",
        name: "Other desk",
        role: "staff",
        centerId: fx.miamiId,
      });
      return real(args);
    }) as typeof real);
    try {
      await expect(create("Late@saqr.com")).rejects.toMatchObject({
        fieldErrors: { email: { code: "emailTaken" } },
      });
    } finally {
      spy.mockRestore();
    }
  });

  it("signs in with the email in any case, and still with the hidden username", async () => {
    const { id } = await create("sign.in@saqr.com");
    for (const identifier of ["sign.in@saqr.com", " SIGN.IN@Saqr.Com "]) {
      const outcome = await attemptSignIn(fx.db, fx.auth, {
        identifier,
        password: "password-1",
        ip: "203.0.113.7",
        headers: new Headers(),
      });
      expect(outcome).toMatchObject({ ok: true, userId: id });
    }
    const wrong = await attemptSignIn(fx.db, fx.auth, {
      identifier: "sign.in@saqr.com",
      password: "wrong-password",
      ip: "203.0.113.8",
      headers: new Headers(),
    });
    expect(wrong).toMatchObject({ ok: false, failure: "invalid" });
  });

  it("the list shows the email, or none for a username-made account; search matches the email", async () => {
    const miami = await testScope(fx, fx.miamiId);
    const { id } = await create("list.me@desk.saqr.com");
    const rows = await listAccounts(fx.db, miamiManager, miami, {});
    expect(rows.find((r) => r.id === id)).toMatchObject({ email: "list.me@desk.saqr.com" });
    // Username-made accounts hold a synthetic address, which is never shown.
    expect(rows.find((r) => r.id === miamiStaff.userId)).toMatchObject({ email: null, username: "staff.miami" });

    expect((await listAccounts(fx.db, miamiManager, miami, { q: "DESK.SAQR" })).map((r) => r.id)).toEqual([id]);
    expect((await listAccounts(fx.db, miamiManager, miami, { q: "list.me@" })).map((r) => r.id)).toEqual([id]);
    // The synthetic domain matches nothing.
    expect(await listAccounts(fx.db, miamiManager, miami, { q: "users.saqr.local" })).toEqual([]);
  });

  it("the actor carries the real email, or null for a synthetic one", async () => {
    const { id } = await create("me@saqr.com");
    expect((await loadActor(fx.db, id))!.email).toBe("me@saqr.com");
    expect((await loadActor(fx.db, miamiStaff.userId))!.email).toBeNull();
  });
});

describe("editing the email", () => {
  const miami = () => testScope(fx, fx.miamiId);
  const create = async (email: string) =>
    createAccount(fx.db, fx.auth, miamiManager, await miami(), {
      name: "Edit",
      email,
      password: "password-1",
      role: "staff",
      permissionSetId: attendanceSet,
    });

  it("changes the email (trimmed, lowercased), logs it, and the new one signs in", async () => {
    const { id } = await create("old.mail@saqr.com");
    await updateAccount(fx.db, miamiManager, await miami(), id, { name: "Edit", email: " New.Mail@Saqr.com " });
    expect((await userRow(id)).email).toBe("new.mail@saqr.com");
    expect((await userRow(id)).username).toBe("old.mail");
    const logs = await fx.db.select().from(activityLog).where(eq(activityLog.action, "account.update"));
    expect(logs.find((l) => l.entityId === id)!.details).toEqual({ username: "old.mail", email: "new.mail@saqr.com" });
    const outcome = await attemptSignIn(fx.db, fx.auth, {
      identifier: "new.mail@saqr.com",
      password: "password-1",
      ip: "203.0.113.9",
      headers: new Headers(),
    });
    expect(outcome).toMatchObject({ ok: true, userId: id });
  });

  it("refuses another account's email in any case on the email field", async () => {
    await create("taken.mail@saqr.com");
    const { id } = await create("mine.mail@saqr.com");
    await expect(
      updateAccount(fx.db, miamiManager, await miami(), id, { name: "Edit", email: "TAKEN.mail@saqr.com" }),
    ).rejects.toMatchObject({ fieldErrors: { email: { code: "emailTaken" } } });
    expect((await userRow(id)).email).toBe("mine.mail@saqr.com");
    // Its own email, unchanged, is fine.
    await updateAccount(fx.db, miamiManager, await miami(), id, { name: "Edit", email: "Mine.Mail@saqr.com" });
  });

  it("validates like creation; an empty email can't replace a real one", async () => {
    const { id } = await create("valid.mail@saqr.com");
    for (const [email, code] of [
      ["not-an-email", "emailFormat"],
      ["x@users.saqr.local", "emailFormat"],
      ["", "required"],
      ["  ", "required"],
    ] as const) {
      await expect(
        updateAccount(fx.db, miamiManager, await miami(), id, { name: "Edit", email }),
        email,
      ).rejects.toMatchObject({ fieldErrors: { email: { code } } });
    }
    expect((await userRow(id)).email).toBe("valid.mail@saqr.com");
  });

  it("a username-made account gets a real email; left empty, it keeps signing in by username", async () => {
    const legacy = await makeActor(fx, { role: "staff", center: "miami", username: "legacy.desk" });
    const synthetic = (await userRow(legacy.userId)).email;
    await updateAccount(fx.db, miamiManager, await miami(), legacy.userId, { name: "Legacy", email: "" });
    expect((await userRow(legacy.userId)).email).toBe(synthetic);

    await updateAccount(fx.db, miamiManager, await miami(), legacy.userId, { name: "Legacy", email: "legacy@saqr.com" });
    expect((await userRow(legacy.userId)).email).toBe("legacy@saqr.com");
    for (const identifier of ["legacy@saqr.com", "legacy.desk"]) {
      const outcome = await attemptSignIn(fx.db, fx.auth, {
        identifier,
        password: "secret123",
        ip: "203.0.113.10",
        headers: new Headers(),
      });
      expect(outcome, identifier).toMatchObject({ ok: true, userId: legacy.userId });
    }
  });

  it("the same protections: no edit of a manager by staff, nobody edits the developer", async () => {
    const m = await miami();
    await expect(
      updateAccount(fx.db, staffManager, m, miamiManager.userId, { name: "x", email: "grab@saqr.com" }),
    ).rejects.toBeInstanceOf(ForbiddenError);
    const all = await testScope(fx, "all");
    await expect(
      updateAccount(fx.db, owner, all, fx.developer.userId, { name: "x", email: "grab@saqr.com" }),
    ).rejects.toBeInstanceOf(NotFoundError);
    await expect(
      updateAccount(fx.db, fx.developer, all, fx.developer.userId, { name: "x", email: "grab@saqr.com" }),
    ).rejects.toBeInstanceOf(ForbiddenError);
    const [dev] = await fx.db.select().from(user).where(eq(user.id, fx.developer.userId));
    expect(dev.email).toBe("dev@example.test");
  });
});
