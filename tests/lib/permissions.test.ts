import { describe, it, expect } from "vitest";
import {
  ACCESS_TABLE,
  PERMISSIONS,
  PERMISSION_VERBS,
  areaRights,
  can,
  canAny,
  canEditPermissionSet,
  canManagePermissionSets,
  grantableBy,
  grantsWithin,
  normalizeGrants,
  requirePermission,
  staffGrants,
  toggleCell,
  type Permission,
  type PermissionHolder,
} from "@/lib/permissions";
import ar from "@/i18n/dictionaries/ar.json";
import en from "@/i18n/dictionaries/en.json";
import { ForbiddenError } from "@/lib/errors";
import type { Role } from "@/lib/roles";

const holder = (role: Role, perms: Permission[] = []): PermissionHolder => ({
  role,
  permissions: new Set(perms),
});

// @ts-expect-error Attendance has no delete cell.
const noAttendanceDelete: Permission = "attendance.delete";
// @ts-expect-error Financial reports are view-only.
const noFinancialAdd: Permission = "financialReports.add";
// @ts-expect-error The old keys are gone.
const noOldKey: Permission = "settings.manage";
void [noAttendanceDelete, noFinancialAdd, noOldKey];

describe("PERMISSIONS", () => {
  it("has 42 cells, in table order with verbs in PERMISSION_VERBS order", () => {
    expect(PERMISSIONS).toHaveLength(42);
    expect(new Set(PERMISSIONS).size).toBe(42);
    const expected = ACCESS_TABLE.flatMap((row) =>
      PERMISSION_VERBS.filter((v) => (row.verbs as readonly string[]).includes(v)).map((v) => `${row.area}.${v}`),
    );
    expect([...PERMISSIONS]).toEqual(expected);
    expect(PERMISSIONS.slice(0, 4)).toEqual(["students.view", "students.add", "students.edit", "students.delete"]);
  });

  it("gives attendance no delete, and the report and log rows view only", () => {
    expect(PERMISSIONS.filter((k) => k.startsWith("attendance."))).toEqual([
      "attendance.view",
      "attendance.add",
      "attendance.edit",
    ]);
    for (const area of ["financialReports", "attendanceReports", "activityLog"]) {
      expect(PERMISSIONS.filter((k) => k.startsWith(`${area}.`))).toEqual([`${area}.view`]);
    }
  });

  it("has 13 areas, the built ones being teachers, groups, rooms, levels and staff", () => {
    expect(ACCESS_TABLE).toHaveLength(13);
    expect(ACCESS_TABLE.filter((r) => r.built).map((r) => r.area)).toEqual([
      "teachers",
      "groups",
      "rooms",
      "levels",
      "staff",
    ]);
  });
});

describe("permission labels", () => {
  const CODE_LIKE = /\b[a-z]+[A-Za-z]*\.(view|add|edit|delete)\b/;

  for (const [lang, dict] of [["ar", ar], ["en", en]] as const) {
    it(`${lang}: a non-empty label for every cell, area and verb, none code-like`, () => {
      const labels = dict.client.permissions;
      const sections: [Record<string, string>, string[]][] = [
        [labels.cells, [...PERMISSIONS]],
        [labels.areas, ACCESS_TABLE.map((r) => r.area)],
        [labels.verbs, [...PERMISSION_VERBS]],
      ];
      for (const [section, keys] of sections) {
        expect(Object.keys(section).sort()).toEqual([...keys].sort());
        for (const value of Object.values(section)) {
          expect(value.trim().length).toBeGreaterThan(0);
          expect(value).not.toMatch(CODE_LIKE);
        }
      }
      expect(Object.keys(labels.areas)).toHaveLength(13);
      expect(Object.keys(labels.verbs)).toHaveLength(4);
    });
  }

  it("has no top-level permissions section left", () => {
    expect("permissions" in ar).toBe(false);
    expect("permissions" in en).toBe(false);
  });
});

describe("can", () => {
  it("gives developer, owner and manager every permission", () => {
    for (const role of ["developer", "owner", "manager"] as const) {
      expect(can(holder(role), "rooms.delete")).toBe(true);
      for (const p of PERMISSIONS) expect(can(holder(role), p)).toBe(true);
    }
  });
  it("uses the set for staff", () => {
    const s = holder("staff", ["rooms.view"]);
    expect(can(s, "rooms.view")).toBe(true);
    expect(can(s, "rooms.add")).toBe(false);
  });
  it("denies students and parents", () => {
    expect(can(holder("student", ["rooms.view"]), "rooms.view")).toBe(false);
    for (const p of PERMISSIONS) {
      expect(can(holder("student", [p]), p)).toBe(false);
      expect(can(holder("parent", [p]), p)).toBe(false);
    }
  });
});

describe("canAny", () => {
  it("is true when any one is held", () => {
    const s = holder("staff", ["teachers.view"]);
    expect(canAny(s, ["levels.view", "teachers.view"])).toBe(true);
    expect(canAny(s, ["levels.view", "rooms.view"])).toBe(false);
    expect(canAny(s, [])).toBe(false);
    expect(canAny(holder("manager"), ["levels.view"])).toBe(true);
  });
});

describe("requirePermission", () => {
  it("throws ForbiddenError when missing", () => {
    expect(() => requirePermission(holder("staff"), "payments.delete")).toThrow(ForbiddenError);
  });
  it("passes when held", () => {
    expect(() => requirePermission(holder("staff", ["payments.delete"]), "payments.delete")).not.toThrow();
  });
});

describe("normalizeGrants", () => {
  it("drops unknown keys, dedupes, adds view for a write, in PERMISSIONS order", () => {
    expect(normalizeGrants(["rooms.delete", "bogus", "rooms.delete"])).toEqual(["rooms.view", "rooms.delete"]);
    expect(normalizeGrants(["staff.add", "groups.edit", "attendance.delete"])).toEqual([
      "groups.view",
      "groups.edit",
      "staff.view",
      "staff.add",
    ]);
    expect(normalizeGrants([])).toEqual([]);
  });
});

describe("toggleCell", () => {
  it("ticking a write ticks view", () => {
    expect(toggleCell([], "groups.add", true)).toEqual(["groups.view", "groups.add"]);
  });
  it("unticking view clears the row and leaves other rows", () => {
    expect(toggleCell(["groups.view", "groups.add", "rooms.view"], "groups.view", false)).toEqual(["rooms.view"]);
  });
  it("unticking a write keeps view", () => {
    expect(toggleCell(["groups.view", "groups.add"], "groups.add", false)).toEqual(["groups.view"]);
  });
  it("ticking view alone adds just view, normalized", () => {
    expect(toggleCell(["rooms.view"], "groups.view", true)).toEqual(["groups.view", "rooms.view"]);
  });
});

describe("grantsWithin", () => {
  it("limits staff to what they hold", () => {
    const s = holder("staff", ["groups.view"]);
    expect(grantsWithin(s, ["groups.view"])).toBe(true);
    expect(grantsWithin(s, ["groups.view", "groups.add"])).toBe(false);
    expect(grantsWithin(s, [])).toBe(true);
  });
  it("is true for the all-permission roles, false for students and parents", () => {
    expect(grantsWithin(holder("manager"), PERMISSIONS)).toBe(true);
    expect(grantsWithin(holder("owner"), PERMISSIONS)).toBe(true);
    expect(grantsWithin(holder("developer"), PERMISSIONS)).toBe(true);
    expect(grantsWithin(holder("student"), [])).toBe(false);
    expect(grantsWithin(holder("parent"), [])).toBe(false);
  });
});

describe("areaRights", () => {
  it("reads a staff member's row", () => {
    expect(areaRights(holder("staff", ["rooms.view", "rooms.edit"]), "rooms")).toEqual({
      view: true,
      add: false,
      edit: true,
      delete: false,
    });
  });
  it("is false for verbs the area lacks, even for a manager", () => {
    expect(areaRights(holder("manager"), "financialReports")).toEqual({
      view: true,
      add: false,
      edit: false,
      delete: false,
    });
    expect(areaRights(holder("manager"), "attendance")).toEqual({ view: true, add: true, edit: true, delete: false });
  });
});

describe("staffGrants", () => {
  it("keeps the known cells of the user's own branch set", () => {
    expect(staffGrants("m", { centerId: "m", permissions: ["groups.view", "x.y"] })).toEqual(new Set(["groups.view"]));
  });
  it("fails closed for another branch's set or no set", () => {
    expect(staffGrants("m", { centerId: "s", permissions: ["groups.view"] }).size).toBe(0);
    expect(staffGrants("m", null).size).toBe(0);
  });
  it("accepts an all-branches set", () => {
    expect(staffGrants("m", { centerId: null, permissions: ["rooms.view"] })).toEqual(new Set(["rooms.view"]));
  });
});

describe("canManagePermissionSets", () => {
  it("is for the developer, the owner and managers only", () => {
    expect(canManagePermissionSets({ role: "developer" })).toBe(true);
    expect(canManagePermissionSets({ role: "owner" })).toBe(true);
    expect(canManagePermissionSets({ role: "manager" })).toBe(true);
    expect(canManagePermissionSets(holder("staff", [...PERMISSIONS]))).toBe(false);
    expect(canManagePermissionSets({ role: "student" })).toBe(false);
  });
});

describe("canEditPermissionSet", () => {
  it("lets a manager edit only their own branch's sets", () => {
    const m = { role: "manager" as const, centerId: "miami" };
    expect(canEditPermissionSet(m, { centerId: "miami" })).toBe(true);
    expect(canEditPermissionSet(m, { centerId: null })).toBe(false);
    expect(canEditPermissionSet(m, { centerId: "seouf" })).toBe(false);
  });
  it("lets the owner and developer edit every set, and staff none", () => {
    for (const role of ["owner", "developer"] as const) {
      for (const centerId of ["miami", null, "seouf"]) {
        expect(canEditPermissionSet({ role, centerId: null }, { centerId })).toBe(true);
      }
    }
    expect(canEditPermissionSet({ role: "staff", centerId: "miami" }, { centerId: "miami" })).toBe(false);
    expect(canEditPermissionSet({ role: "manager", centerId: null }, { centerId: null })).toBe(false);
  });
});

describe("grantableBy", () => {
  it("limits staff with staff.add or staff.edit to what they hold", () => {
    for (const k of ["staff.add", "staff.edit"] as const) {
      const s = holder("staff", ["staff.view", k, "attendance.add"]);
      expect(grantableBy(s, ["attendance.add", "financialReports.view"])).toEqual(["attendance.add"]);
    }
  });
  it("returns [] for staff with neither", () => {
    expect(grantableBy(holder("staff", ["staff.view", "attendance.add"]), ["attendance.add"])).toEqual([]);
  });
  it("returns everything for developer, owner and manager", () => {
    const req: Permission[] = ["financialReports.view", "activityLog.view"];
    expect(grantableBy(holder("developer"), req)).toEqual(req);
    expect(grantableBy(holder("owner"), req)).toEqual(req);
    expect(grantableBy(holder("manager"), req)).toEqual(req);
  });
  it("returns [] for student and parent", () => {
    expect(grantableBy(holder("student"), ["activityLog.view"])).toEqual([]);
    expect(grantableBy(holder("parent"), ["activityLog.view"])).toEqual([]);
  });
});
