import { describe, it, expect } from "vitest";
import {
  PERMISSIONS,
  can,
  requirePermission,
  grantableBy,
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

describe("can", () => {
  it("gives developer, owner and manager every permission", () => {
    for (const p of PERMISSIONS) {
      expect(can(holder("developer"), p)).toBe(true);
      expect(can(holder("manager"), p)).toBe(true);
      expect(can(holder("owner"), p)).toBe(true);
    }
  });
  it("uses the set for staff", () => {
    const s = holder("staff", ["attendance.take"]);
    expect(can(s, "attendance.take")).toBe(true);
    expect(can(s, "reports.financial")).toBe(false);
  });
  it("denies students and parents", () => {
    for (const p of PERMISSIONS) {
      expect(can(holder("student", [p]), p)).toBe(false);
      expect(can(holder("parent", [p]), p)).toBe(false);
    }
  });
});

describe("requirePermission", () => {
  it("throws ForbiddenError when missing", () => {
    expect(() => requirePermission(holder("staff"), "payments.void")).toThrow(ForbiddenError);
  });
  it("passes when held", () => {
    expect(() => requirePermission(holder("staff", ["payments.void"]), "payments.void")).not.toThrow();
  });
});

describe("grantableBy", () => {
  it("limits staff with accounts.manage to what they hold", () => {
    const s = holder("staff", ["accounts.manage", "attendance.take"]);
    expect(grantableBy(s, ["attendance.take", "reports.financial"])).toEqual(["attendance.take"]);
  });
  it("returns [] for staff without accounts.manage", () => {
    expect(grantableBy(holder("staff", ["attendance.take"]), ["attendance.take"])).toEqual([]);
  });
  it("returns everything for developer, owner and manager", () => {
    const req: Permission[] = ["reports.financial", "logs.view"];
    expect(grantableBy(holder("developer"), req)).toEqual(req);
    expect(grantableBy(holder("owner"), req)).toEqual(req);
    expect(grantableBy(holder("manager"), req)).toEqual(req);
  });
  it("returns [] for student and parent", () => {
    expect(grantableBy(holder("student"), ["logs.view"])).toEqual([]);
    expect(grantableBy(holder("parent"), ["logs.view"])).toEqual([]);
  });
});

describe("permission labels", () => {
  it("has 18 permissions each with a non-empty label in both dictionaries", () => {
    expect(PERMISSIONS).toHaveLength(18);
    for (const dict of [ar, en]) {
      const labels = dict.permissions as Record<string, string>;
      for (const p of PERMISSIONS) {
        expect(labels[p]?.trim().length).toBeGreaterThan(0);
      }
      expect(Object.keys(labels).sort()).toEqual([...PERMISSIONS].sort());
    }
  });
});
