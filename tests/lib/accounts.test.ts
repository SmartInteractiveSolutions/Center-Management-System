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
const staffManager = actor("s1", "staff", MIAMI, ["staff.view", "staff.add", "staff.edit", "attendance.add"]);
const plainStaff = actor("s2", "staff", MIAMI, ["attendance.add"]);
const staffViewer = actor("s3", "staff", MIAMI, ["staff.view"]);
const studentEditor = actor("s4", "staff", MIAMI, ["staff.view", "staff.edit", "students.view", "students.edit"]);
const parentEditor = actor("s5", "staff", MIAMI, ["parents.view", "parents.edit"]);
const staffEditorOnly = actor("s6", "staff", MIAMI, ["staff.view", "staff.edit"]);

describe("canManage", () => {
  const cases: [string, AccountActor, AccountTarget, boolean][] = [
    ["developer -> owner", developer, target("own", "owner", null), true],
    ["owner -> developer", owner, target("dev", "developer", null), false],
    ["owner -> themselves", owner, target("own", "owner", null), false],
    ["owner -> another owner", owner, target("own2", "owner", null), false],
    ["developer -> a second owner", developer, target("own2", "owner", null), true],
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
      "staff{staff.view,staff.add,staff.edit,attendance.add} -> staff{attendance.add}",
      staffManager,
      target("x", "staff", MIAMI, ["attendance.add"]),
      true,
    ],
    [
      "same staff -> staff{payments.add}",
      staffManager,
      target("x", "staff", MIAMI, ["payments.add"]),
      false,
    ],
    ["same staff -> Miami manager", staffManager, target("m2", "manager", MIAMI), false],
    ["same staff -> Seouf staff", staffManager, target("x", "staff", SEOUF), false],
    ["same staff (no students.edit) -> Miami student", staffManager, target("x", "student", MIAMI), false],
    ["same staff (no parents.edit) -> Miami parent", staffManager, target("x", "parent", MIAMI), false],
    ["same staff -> themselves", staffManager, target("s1", "staff", MIAMI), false],
    ["staff without staff.edit -> staff", plainStaff, target("x", "staff", MIAMI), false],
    ["staff without students.edit -> student", plainStaff, target("x", "student", MIAMI), false],
    ["staff with only staff.view -> staff", staffViewer, target("x", "staff", MIAMI), false],
    ["staff with only staff.view -> staff with nothing", staffViewer, target("x", "staff", MIAMI, []), false],
    ["staff{staff.edit,students.edit} -> Miami student", studentEditor, target("x", "student", MIAMI), true],
    ["staff{staff.edit,students.edit} -> Seouf student", studentEditor, target("x", "student", SEOUF), false],
    ["staff{staff.edit,students.edit} -> Miami parent", studentEditor, target("x", "parent", MIAMI), false],
    ["staff{parents.edit} -> Miami parent", parentEditor, target("x", "parent", MIAMI), true],
    ["staff{parents.edit} -> staff{}", parentEditor, target("x", "staff", MIAMI), false],
    ["staff{staff.edit} -> staff{}", staffEditorOnly, target("x", "staff", MIAMI), true],
    [
      "staff{staff.edit} -> staff{staff.view,staff.edit,attendance.add}",
      staffEditorOnly,
      target("x", "staff", MIAMI, ["staff.view", "staff.edit", "attendance.add"]),
      false,
    ],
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
  it("owner sees everyone but the developer, other owners included", () => {
    expect(canSeeAccount(owner, target("dev", "developer", null))).toBe(false);
    expect(canSeeAccount(owner, target("own2", "owner", null))).toBe(true);
    expect(canSeeAccount(owner, target("x", "manager", SEOUF))).toBe(true);
  });
  it("center-bound actors see their own center only", () => {
    expect(canSeeAccount(manager, target("x", "staff", MIAMI))).toBe(true);
    expect(canSeeAccount(manager, target("x", "staff", SEOUF))).toBe(false);
    expect(canSeeAccount(manager, target("own", "owner", null))).toBe(false);
    expect(canSeeAccount(staffManager, target("x", "staff", MIAMI))).toBe(true);
    expect(canSeeAccount(plainStaff, target("x", "staff", MIAMI))).toBe(false);
  });
  it("staff with only staff.view see a same-branch account but cannot manage it", () => {
    const t = target("x", "staff", MIAMI);
    expect(canSeeAccount(staffViewer, t)).toBe(true);
    expect(canSeeAccount(staffViewer, target("x", "staff", SEOUF))).toBe(false);
    expect(canManage(staffViewer, t)).toBe(false);
  });
});

describe("creatableRoles", () => {
  it("developer: an owner too, however many owners exist", () => {
    expect(creatableRoles(developer)).toEqual(["owner", "manager", "staff"]);
  });
  it("owner: another owner too", () => {
    expect(creatableRoles(owner)).toEqual(["owner", "manager", "staff"]);
  });
  it("manager and staff with staff.add: never an owner", () => {
    expect(creatableRoles(manager)).toEqual(["staff"]);
    expect(creatableRoles(staffManager)).toEqual(["staff"]);
  });
  it("anyone else", () => {
    expect(creatableRoles(plainStaff)).toEqual([]);
    expect(creatableRoles(staffEditorOnly)).toEqual([]);
    expect(creatableRoles(staffViewer)).toEqual([]);
    expect(creatableRoles(actor("st", "student", MIAMI))).toEqual([]);
  });
});
