import { eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { activityLog, session, user, userPermissions } from "@/db/schema";
import { ForbiddenError, NotFoundError, ValidationError } from "@/lib/errors";
import type { Actor } from "@/server/actor";
import { loadActor } from "@/server/actor";
import {
  createAccount,
  getAccount,
  listAccounts,
  resetAccountPassword,
  setAccountActive,
  setAccountPermissions,
  updateAccount,
} from "@/server/accounts";
import { createFixture, makeActor, type Fixture } from "../helpers/fixtures";
import { testScope } from "../helpers/scope";

let fx: Fixture;
let owner: Actor;
let miamiManager: Actor;
let miamiStaff: Actor;
let seoufStaff: Actor;
let staffManager: Actor;
let heavyStaff: Actor;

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
  // Until Task 4, accounts.ts still reads a target's ticks from user_permissions, while
  // makeActor now grants through a permission set: mirror the targets' grants there.
  for (const a of [miamiStaff, staffManager, heavyStaff]) {
    await fx.db
      .insert(userPermissions)
      .values([...a.permissions].map((permission) => ({ userId: a.userId, permission })));
  }
});

describe("owner creation", () => {
  it("developer creates the owner in all scope; a second owner is refused", async () => {
    const all = await testScope(fx, "all");
    const { id } = await createAccount(fx.db, fx.auth, fx.developer, all, {
      name: "The Owner",
      username: "the.owner",
      password: "password-1",
      role: "owner",
    });
    const [row] = await fx.db.select().from(user).where(eq(user.id, id));
    expect(row.centerId).toBeNull();
    expect(row.role).toBe("owner");
    owner = (await loadActor(fx.db, id))!;
    expect(
      await codeOf(
        createAccount(fx.db, fx.auth, fx.developer, all, {
          name: "Second",
          username: "second.owner",
          password: "password-1",
          role: "owner",
        }),
      ),
    ).toBe("ownerExists");
  });

  it("the owner cannot create an owner", async () => {
    const all = await testScope(fx, "all");
    expect(
      await codeOf(
        createAccount(fx.db, fx.auth, owner, all, {
          name: "x",
          username: "owner.two",
          password: "password-1",
          role: "owner",
        }),
      ),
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

  it("getAccount returns the permissions", async () => {
    const miami = await testScope(fx, fx.miamiId);
    const a = await getAccount(fx.db, miamiManager, miami, miamiStaff.userId);
    expect(a.permissions).toEqual(["attendance.add"]);
    expect(a.manageable).toBe(true);
  });

  it("staff without staff.view can't list", async () => {
    const miami = await testScope(fx, fx.miamiId);
    await expect(listAccounts(fx.db, miamiStaff, miami, {})).rejects.toBeInstanceOf(
      ForbiddenError,
    );
  });
});

describe("privilege escalation", () => {
  it("staff with staff.add cannot grant a permission they lack", async () => {
    const miami = await testScope(fx, fx.miamiId);
    expect(
      await codeOf(
        createAccount(fx.db, fx.auth, staffManager, miami, {
          name: "n",
          username: "esc.one",
          password: "password-1",
          role: "staff",
          permissions: ["payments.add"],
        }),
      ),
    ).toBe("cannotGrant");
    const [none] = await fx.db.select().from(user).where(eq(user.username, "esc.one"));
    expect(none).toBeUndefined();
  });

  it("staff with staff.add can grant a permission they hold", async () => {
    const miami = await testScope(fx, fx.miamiId);
    const { id } = await createAccount(fx.db, fx.auth, staffManager, miami, {
      name: "n",
      username: "esc.two",
      password: "password-1",
      role: "staff",
      permissions: ["attendance.add"],
    });
    const perms = await fx.db.select().from(userPermissions).where(eq(userPermissions.userId, id));
    expect(perms.map((p) => p.permission)).toEqual(["attendance.add"]);
  });

  it("cannot create a manager", async () => {
    const miami = await testScope(fx, fx.miamiId);
    expect(
      await codeOf(
        createAccount(fx.db, fx.auth, staffManager, miami, {
          name: "n",
          username: "esc.mgr",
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

  it("cannot raise permissions on staff beyond their own", async () => {
    const miami = await testScope(fx, fx.miamiId);
    expect(
      await codeOf(
        setAccountPermissions(fx.db, staffManager, miami, miamiStaff.userId, [
          "attendance.add",
          "payments.delete",
        ]),
      ),
    ).toBe("cannotGrant");
    expect(
      await codeOf(setAccountPermissions(fx.db, staffManager, miami, heavyStaff.userId, [])),
    ).toBe("forbidden");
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
  it("unknown permission is a ValidationError", async () => {
    const miami = await testScope(fx, fx.miamiId);
    await expect(
      createAccount(fx.db, fx.auth, miamiManager, miami, {
        name: "n",
        username: "val.one",
        password: "password-1",
        role: "staff",
        permissions: ["foo.bar"],
      }),
    ).rejects.toBeInstanceOf(ValidationError);
  });

  it("permissions on a non-staff role", async () => {
    const miami = await testScope(fx, fx.miamiId);
    expect(
      await codeOf(
        createAccount(fx.db, fx.auth, owner, miami, {
          name: "n",
          username: "val.two",
          password: "password-1",
          role: "manager",
          permissions: ["attendance.add"],
        }),
      ),
    ).toBe("permissionsStaffOnly");
  });

  it("password length and username format", async () => {
    const miami = await testScope(fx, fx.miamiId);
    await expect(
      createAccount(fx.db, fx.auth, miamiManager, miami, {
        name: "n",
        username: "val.three",
        password: "short",
        role: "staff",
      }),
    ).rejects.toMatchObject({ fieldErrors: { password: { code: "passwordLength" } } });
    await expect(
      createAccount(fx.db, fx.auth, miamiManager, miami, {
        name: "n",
        username: "no spaces!",
        password: "password-1",
        role: "staff",
      }),
    ).rejects.toMatchObject({ fieldErrors: { username: { code: "usernameFormat" } } });
  });

  it("creating in all scope asks for a branch", async () => {
    const all = await testScope(fx, "all");
    expect(
      await codeOf(
        createAccount(fx.db, fx.auth, owner, all, {
          name: "n",
          username: "val.four",
          password: "password-1",
          role: "staff",
        }),
      ),
    ).toBe("chooseBranch");
  });

  it("normalizes the username and rejects a case-variant duplicate", async () => {
    const miami = await testScope(fx, fx.miamiId);
    const { id } = await createAccount(fx.db, fx.auth, miamiManager, miami, {
      name: "New",
      username: " New.User ",
      password: "password-1",
      role: "staff",
      phone: "٠١٠١٢٣٤٥٦٧٨",
    });
    const [row] = await fx.db.select().from(user).where(eq(user.id, id));
    expect(row.username).toBe("new.user");
    expect(row.phone).toBe("01012345678");
    expect(
      await codeOf(
        createAccount(fx.db, fx.auth, miamiManager, miami, {
          name: "Again",
          username: "NEW.user",
          password: "password-1",
          role: "staff",
        }),
      ),
    ).toBe("usernameTaken");
  });

  it("records activity without a password", async () => {
    const rows = await fx.db.select().from(activityLog).where(eq(activityLog.action, "account.create"));
    expect(rows.length).toBeGreaterThan(0);
    expect(JSON.stringify(rows)).not.toContain("password-1");
    expect(rows[0].details).toHaveProperty("role");
    expect(rows[0].details).toHaveProperty("username");
  });
});

describe("password reset", () => {
  it("revokes sessions, changes the password", async () => {
    const miami = await testScope(fx, fx.miamiId);
    const { id } = await createAccount(fx.db, fx.auth, miamiManager, miami, {
      name: "Reset Me",
      username: "reset.me",
      password: "old-password-1",
      role: "staff",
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
      .where(eq(activityLog.action, "account.password_reset"));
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

describe("updates and permissions", () => {
  it("staff to manager clears permissions; manager to staff starts with none", async () => {
    const miami = await testScope(fx, fx.miamiId);
    const { id } = await createAccount(fx.db, fx.auth, owner, miami, {
      name: "Promote",
      username: "promote.me",
      password: "password-1",
      role: "staff",
      permissions: ["attendance.add", "groups.view"],
    });
    await updateAccount(fx.db, owner, miami, id, { name: "Promoted", role: "manager" });
    const perms = await fx.db.select().from(userPermissions).where(eq(userPermissions.userId, id));
    expect(perms).toHaveLength(0);
    const [row] = await fx.db.select().from(user).where(eq(user.id, id));
    expect(row.role).toBe("manager");
    expect(row.name).toBe("Promoted");

    await updateAccount(fx.db, owner, miami, id, { name: "Promoted", role: "staff" });
    const [demoted] = await fx.db.select().from(user).where(eq(user.id, id));
    expect(demoted.role).toBe("staff");
    expect(
      await fx.db.select().from(userPermissions).where(eq(userPermissions.userId, id)),
    ).toHaveLength(0);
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

  it("setAccountPermissions replaces the set; only staff", async () => {
    const miami = await testScope(fx, fx.miamiId);
    await setAccountPermissions(fx.db, miamiManager, miami, miamiStaff.userId, [
      "groups.view",
      "students.view",
    ]);
    const a = await getAccount(fx.db, miamiManager, miami, miamiStaff.userId);
    expect([...a.permissions].sort()).toEqual(["groups.view", "students.view"]);
    expect(
      await codeOf(setAccountPermissions(fx.db, owner, miami, miamiManager.userId, ["groups.view"])),
    ).toBe("permissionsStaffOnly");
    await expect(
      setAccountPermissions(fx.db, miamiManager, miami, miamiStaff.userId, ["nope"]),
    ).rejects.toBeInstanceOf(ValidationError);
  });
});
