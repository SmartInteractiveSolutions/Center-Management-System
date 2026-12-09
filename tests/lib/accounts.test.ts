import { describe, expect, it } from "vitest";
import {
  canManage,
  canSeeAccount,
  creatableRoles,
  type AccountActor,
  type AccountTarget,
} from "@/lib/accounts";
import type { Permission } from "@/lib/permissions";
import type { Role } from "@/lib/roles";

const MIAMI = "miami";
const SEOUF = "seouf";

function actor(
  userId: string,
  role: Role,
  centerId: string | null,
  perms: Permission[] = [],
): AccountActor {
  return { userId, role, centerId, permissions: new Set(perms) };
}
function target(
  id: string,
  role: Role,
  centerId: string | null,
  perms: Permission[] = [],
): AccountTarget {
  return { id, role, centerId, permissions: new Set(perms) };
}

const developer = actor("dev", "developer", null);
const owner = actor("own", "owner", null);
const manager = actor("m1", "manager", MIAMI);
const staffManager = actor("s1", "staff", MIAMI, ["accounts.manage", "attendance.take"]);
const plainStaff = actor("s2", "staff", MIAMI, ["attendance.take"]);

describe("canManage", () => {
  const cases: [string, AccountActor, AccountTarget, boolean][] = [
    ["developer -> owner", developer, target("own", "owner", null), true],
    ["owner -> developer", owner, target("dev", "developer", null), false],
    ["owner -> themselves", owner, target("own", "owner", null), false],
    ["developer -> themselves", developer, target("dev", "developer", null), false],
    ["owner -> Seouf manager", owner, target("x", "manager", SEOUF), true],
    ["Miami manager -> Seouf staff", manager, target("x", "staff", SEOUF), false],
    ["Miami manager -> other Miami manager", manager, target("m2", "manager", MIAMI), false],
    ["Miami manager -> owner", manager, target("own", "owner", null), false],
    ["Miami manager -> Miami staff", manager, target("x", "staff", MIAMI), true],
    ["Miami manager -> Miami student", manager, target("x", "student", MIAMI), true],
    ["Miami manager -> Miami parent", manager, target("x", "parent", MIAMI), true],
    ["Miami manager -> themselves", manager, target("m1", "manager", MIAMI), false],
    [
      "staff{accounts.manage,attendance.take} -> staff{attendance.take}",
      staffManager,
      target("x", "staff", MIAMI, ["attendance.take"]),
      true,
    ],
    [
      "same staff -> staff{payments.collect}",
      staffManager,
      target("x", "staff", MIAMI, ["payments.collect"]),
      false,
    ],
    ["same staff -> Miami manager", staffManager, target("m2", "manager", MIAMI), false],
    ["same staff -> Seouf staff", staffManager, target("x", "staff", SEOUF), false],
    ["same staff -> Miami student", staffManager, target("x", "student", MIAMI), true],
    ["same staff -> themselves", staffManager, target("s1", "staff", MIAMI), false],
    ["staff without accounts.manage -> staff", plainStaff, target("x", "staff", MIAMI), false],
    ["staff without accounts.manage -> student", plainStaff, target("x", "student", MIAMI), false],
    ["student -> anyone", actor("st", "student", MIAMI), target("x", "student", MIAMI), false],
  ];
  it.each(cases)("%s", (_name, a, t, expected) => {
    expect(canManage(a, t)).toBe(expected);
  });
});

describe("canSeeAccount", () => {
  it("developer sees everyone", () => {
    expect(canSeeAccount(developer, target("own", "owner", null))).toBe(true);
    expect(canSeeAccount(developer, target("x", "staff", SEOUF))).toBe(true);
  });
  it("owner sees everyone but the developer", () => {
    expect(canSeeAccount(owner, target("dev", "developer", null))).toBe(false);
    expect(canSeeAccount(owner, target("x", "manager", SEOUF))).toBe(true);
  });
  it("center-bound actors see their own center only", () => {
    expect(canSeeAccount(manager, target("x", "staff", MIAMI))).toBe(true);
    expect(canSeeAccount(manager, target("x", "staff", SEOUF))).toBe(false);
    expect(canSeeAccount(manager, target("own", "owner", null))).toBe(false);
    expect(canSeeAccount(staffManager, target("x", "staff", MIAMI))).toBe(true);
    expect(canSeeAccount(plainStaff, target("x", "staff", MIAMI))).toBe(false);
  });
});

describe("creatableRoles", () => {
  it("developer", () => {
    expect(creatableRoles(developer, false)).toEqual(["owner", "manager", "staff"]);
    expect(creatableRoles(developer, true)).toEqual(["manager", "staff"]);
  });
  it("owner", () => {
    expect(creatableRoles(owner, false)).toEqual(["manager", "staff"]);
  });
  it("manager and staff with accounts.manage", () => {
    expect(creatableRoles(manager, true)).toEqual(["staff"]);
    expect(creatableRoles(staffManager, true)).toEqual(["staff"]);
  });
  it("anyone else", () => {
    expect(creatableRoles(plainStaff, true)).toEqual([]);
    expect(creatableRoles(actor("st", "student", MIAMI), true)).toEqual([]);
  });
});
