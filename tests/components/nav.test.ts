import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { NAV_GROUPS, isSoonHref, showsSoon, visibleNav, type NavGroup } from "@/components/shell/nav";
import type { Permission, PermissionHolder } from "@/lib/permissions";
import type { Role } from "@/lib/roles";

const holder = (role: Role, perms: Permission[] = []): PermissionHolder => ({
  role,
  permissions: new Set(perms),
});

const allBuilt: readonly NavGroup[] = NAV_GROUPS.map((g) => ({
  ...g,
  items: g.items.map((i) => ({ ...i, built: true })),
}));

const keys = (groups: ReturnType<typeof visibleNav>) =>
  groups.flatMap((g) => g.items.map((i) => i.key));

describe("visibleNav with the real NAV_GROUPS", () => {
  it("developer and owner see all 16 items; exactly the six built ones plus the dashboard have soon: false", () => {
    const built = ["dashboard", "teachers", "staff", "groups", "rooms", "branches", "settings"];
    for (const role of ["developer", "owner"] as const) {
      const items = visibleNav(holder(role)).flatMap((g) => g.items);
      expect(items).toHaveLength(16);
      for (const i of items) expect(i.soon, i.key).toBe(!built.includes(i.key));
      expect(items.filter((i) => !i.soon)).toHaveLength(7);
    }
  });

  it("pins the href and icon of each built item", () => {
    const items = NAV_GROUPS.flatMap((g) => g.items);
    const pick = (k: string) => {
      const i = items.find((x) => x.key === k)!;
      return [i.href, i.icon, i.built];
    };
    expect(pick("teachers")).toEqual(["/admin/teachers", "UserRoundPen", true]);
    expect(pick("staff")).toEqual(["/admin/staff", "IdCard", true]);
    expect(pick("groups")).toEqual(["/admin/groups", "UsersRound", true]);
    expect(pick("rooms")).toEqual(["/admin/rooms", "DoorOpen", true]);
    expect(pick("branches")).toEqual(["/admin/branches", "Building2", true]);
    expect(pick("settings")).toEqual(["/admin/settings", "Settings", true]);
  });

  it("a manager sees dashboard, teachers, staff, groups, rooms and settings, and not branches", () => {
    expect(keys(visibleNav(holder("manager")))).toEqual([
      "dashboard",
      "teachers",
      "staff",
      "groups",
      "rooms",
      "settings",
    ]);
  });

  it("staff with groups.view see dashboard and groups", () => {
    expect(keys(visibleNav(holder("staff", ["groups.view"])))).toEqual(["dashboard", "groups"]);
  });

  it("staff with attendance.take don't see groups, rooms, teachers, settings or staff", () => {
    const k = keys(visibleNav(holder("staff", ["attendance.take"])));
    for (const x of ["groups", "rooms", "teachers", "settings", "staff"]) expect(k).not.toContain(x);
    expect(k).toEqual(["dashboard"]);
  });

  it("student and parent see nothing", () => {
    expect(visibleNav(holder("student"))).toEqual([]);
    expect(visibleNav(holder("parent"))).toEqual([]);
  });

  it("showsSoon is true only for developer and owner", () => {
    expect(showsSoon("developer")).toBe(true);
    expect(showsSoon("owner")).toBe(true);
    expect(showsSoon("manager")).toBe(false);
    expect(showsSoon("staff")).toBe(false);
  });
});

describe("visibleNav with every item built", () => {
  it("a manager sees 15 items (everything but branches)", () => {
    const k = keys(visibleNav(holder("manager"), allBuilt));
    expect(k).toHaveLength(15);
    expect(k).not.toContain("branches");
  });

  it("staff with students.view see dashboard, students and parents", () => {
    expect(keys(visibleNav(holder("staff", ["students.view"]), allBuilt))).toEqual([
      "dashboard",
      "students",
      "parents",
    ]);
  });

  it("staff with grades.enter see exams", () => {
    expect(keys(visibleNav(holder("staff", ["grades.enter"]), allBuilt))).toContain("exams");
  });

  it("only developer and owner see branches", () => {
    expect(keys(visibleNav(holder("developer"), allBuilt))).toContain("branches");
    expect(keys(visibleNav(holder("owner"), allBuilt))).toContain("branches");
    expect(keys(visibleNav(holder("manager"), allBuilt))).not.toContain("branches");
  });

  it("every item has soon: false", () => {
    const items = visibleNav(holder("owner"), allBuilt).flatMap((g) => g.items);
    expect(items.every((i) => i.soon === false)).toBe(true);
  });

  it("empty groups are dropped", () => {
    const groups = visibleNav(holder("staff", []), allBuilt);
    expect(groups.map((g) => g.key)).toEqual(["main"]);
  });
});

describe("isSoonHref", () => {
  it("is true for non-built pages", () => {
    expect(isSoonHref("/admin/payments")).toBe(true);
    expect(isSoonHref("/admin/attendance")).toBe(true);
  });
  it("is false for built and unknown pages, with exact matching", () => {
    expect(isSoonHref("/admin/account/password")).toBe(false);
    expect(isSoonHref("/admin/rooms")).toBe(false);
    expect(isSoonHref("/admin")).toBe(false);
    expect(isSoonHref("/admin/nope")).toBe(false);
    expect(isSoonHref("/admin/rooms/x")).toBe(false);
  });
});

describe("nav labels", () => {
  it("every NavKey and NavGroupKey has a label in both dictionaries", () => {
    for (const lang of ["ar", "en"]) {
      const dict = JSON.parse(
        readFileSync(join(process.cwd(), "src/i18n/dictionaries", `${lang}.json`), "utf8"),
      );
      for (const g of NAV_GROUPS) {
        expect(dict.nav.groups[g.key], `${lang} group ${g.key}`).toBeTruthy();
        for (const i of g.items) expect(dict.nav.items[i.key], `${lang} item ${i.key}`).toBeTruthy();
      }
      expect(dict.nav.soon).toBeTruthy();
    }
  });
});
