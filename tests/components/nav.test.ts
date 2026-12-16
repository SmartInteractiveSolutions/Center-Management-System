import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { NAV_GROUPS, isSoonHref, showsSoon, visibleNav, type NavGroup } from "@/components/shell/nav";
import { PERMISSIONS, type Permission, type PermissionHolder } from "@/lib/permissions";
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
  it("developer and owner see all 20 items; exactly the fifteen built ones plus the dashboard have soon: false", () => {
    const built = [
      "dashboard",
      "attendance",
      "collectPayment",
      "students",
      "parents",
      "teachers",
      "staff",
      "groups",
      "rooms",
      "campaigns",
      "payments",
      "branches",
      "permissionSets",
      "cards",
      "newTerm",
      "settings",
    ];
    for (const role of ["developer", "owner"] as const) {
      const items = visibleNav(holder(role)).flatMap((g) => g.items);
      expect(items).toHaveLength(20);
      for (const i of items) expect(i.soon, i.key).toBe(!built.includes(i.key));
      expect(items.filter((i) => !i.soon)).toHaveLength(16);
    }
  });

  it("the admin group is branches, permission sets, cards, new term, settings, then the activity log", () => {
    const admin = NAV_GROUPS.find((g) => g.key === "admin")!;
    expect(admin.items.map((i) => i.key)).toEqual([
      "branches",
      "permissionSets",
      "cards",
      "newTerm",
      "settings",
      "activityLog",
    ]);
  });

  it("staff holding all 46 keys don't see permission sets", () => {
    expect(keys(visibleNav(holder("staff", [...PERMISSIONS])))).not.toContain("permissionSets");
    expect(keys(visibleNav(holder("staff", [...PERMISSIONS]), allBuilt))).not.toContain("permissionSets");
  });

  it("staff holding all 46 keys don't see cards; the developer, the owner and managers do", () => {
    expect(keys(visibleNav(holder("staff", [...PERMISSIONS]), allBuilt))).not.toContain("cards");
    for (const role of ["developer", "owner", "manager"] as const) {
      expect(keys(visibleNav(holder(role))), role).toContain("cards");
    }
  });

  it("staff holding all 46 keys don't see new term; the developer, the owner and managers do", () => {
    expect(keys(visibleNav(holder("staff", [...PERMISSIONS]), allBuilt))).not.toContain("newTerm");
    for (const role of ["developer", "owner", "manager"] as const) {
      expect(keys(visibleNav(holder(role))), role).toContain("newTerm");
    }
  });

  it("pins the href and icon of each built item", () => {
    const items = NAV_GROUPS.flatMap((g) => g.items);
    const pick = (k: string) => {
      const i = items.find((x) => x.key === k)!;
      return [i.href, i.icon, i.built];
    };
    expect(pick("attendance")).toEqual(["/admin/attendance", "ClipboardCheck", true]);
    expect(pick("collectPayment")).toEqual(["/admin/payments/collect", "Wallet", true]);
    expect(pick("payments")).toEqual(["/admin/payments", "Receipt", true]);
    expect(pick("students")).toEqual(["/admin/students", "GraduationCap", true]);
    expect(pick("parents")).toEqual(["/admin/parents", "Users", true]);
    expect(pick("teachers")).toEqual(["/admin/teachers", "UserRoundPen", true]);
    expect(pick("staff")).toEqual(["/admin/staff", "IdCard", true]);
    expect(pick("groups")).toEqual(["/admin/groups", "UsersRound", true]);
    expect(pick("rooms")).toEqual(["/admin/rooms", "DoorOpen", true]);
    expect(pick("campaigns")).toEqual(["/admin/campaigns", "Megaphone", true]);
    expect(pick("branches")).toEqual(["/admin/branches", "Building2", true]);
    expect(pick("permissionSets")).toEqual(["/admin/permission-sets", "ShieldCheck", true]);
    expect(pick("cards")).toEqual(["/admin/cards", "CreditCard", true]);
    expect(pick("newTerm")).toEqual(["/admin/new-term", "CalendarSync", true]);
    expect(pick("settings")).toEqual(["/admin/settings", "Settings", true]);
  });

  it("a manager sees dashboard, attendance, collect, students, parents, teachers, staff, groups, rooms, campaigns, payments, permission sets, cards, new term and settings, and not branches", () => {
    expect(keys(visibleNav(holder("manager")))).toEqual([
      "dashboard",
      "attendance",
      "collectPayment",
      "students",
      "parents",
      "teachers",
      "staff",
      "groups",
      "rooms",
      "campaigns",
      "payments",
      "permissionSets",
      "cards",
      "newTerm",
      "settings",
    ]);
  });

  it("staff with groups.view see dashboard and groups", () => {
    expect(keys(visibleNav(holder("staff", ["groups.view"])))).toEqual(["dashboard", "groups"]);
  });

  it("staff with attendance.add don't see groups, rooms, teachers, settings or staff", () => {
    const k = keys(visibleNav(holder("staff", ["attendance.add"])));
    for (const x of ["groups", "rooms", "teachers", "settings", "staff"]) expect(k).not.toContain(x);
    expect(k).toEqual(["dashboard", "attendance"]);
  });

  it("attendance shows for attendance.add or attendance.view, not for attendance.edit alone", () => {
    expect(keys(visibleNav(holder("staff", ["attendance.view"])))).toEqual(["dashboard", "attendance"]);
    expect(keys(visibleNav(holder("staff", ["attendance.add"])))).toEqual(["dashboard", "attendance"]);
    expect(keys(visibleNav(holder("staff", ["attendance.edit"])))).toEqual(["dashboard"]);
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
  it("a manager sees 19 items (everything but branches)", () => {
    const k = keys(visibleNav(holder("manager"), allBuilt));
    expect(k).toHaveLength(19);
    expect(k).not.toContain("branches");
  });

  it("staff with students.view see students but not parents", () => {
    expect(keys(visibleNav(holder("staff", ["students.view"]), allBuilt))).toEqual(["dashboard", "students"]);
  });

  it("staff with parents.view see parents", () => {
    expect(keys(visibleNav(holder("staff", ["parents.view"]), allBuilt))).toEqual(["dashboard", "parents"]);
  });

  it("staff with exams.view see exams", () => {
    expect(keys(visibleNav(holder("staff", ["exams.view"]), allBuilt))).toContain("exams");
  });

  it("each built item follows its area's view cell", () => {
    const cases: [Permission, string][] = [
      ["teachers.view", "teachers"],
      ["staff.view", "staff"],
      ["groups.view", "groups"],
      ["rooms.view", "rooms"],
      ["levels.view", "settings"],
      ["campaigns.view", "campaigns"],
      ["payments.view", "payments"],
      ["payments.add", "collectPayment"],
    ];
    for (const [p, key] of cases) {
      expect(keys(visibleNav(holder("staff", [p]))), p).toEqual(["dashboard", key]);
    }
    expect(keys(visibleNav(holder("staff", ["rooms.add", "rooms.edit", "rooms.delete"])))).toEqual(["dashboard"]);
  });

  it("the daily, finance and log items follow their new cells", () => {
    const cases: [Permission, string[]][] = [
      ["attendance.add", ["attendance"]],
      ["attendance.view", ["attendance"]],
      ["payments.add", ["collectPayment"]],
      ["groups.view", ["todaySchedule", "groups"]],
      ["payments.view", ["payments"]],
      ["financialReports.view", ["reports"]],
      ["attendanceReports.view", ["reports"]],
      ["activityLog.view", ["activityLog"]],
    ];
    for (const [p, expected] of cases) {
      expect(keys(visibleNav(holder("staff", [p]), allBuilt)), p).toEqual(["dashboard", ...expected]);
    }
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
    expect(isSoonHref("/admin/exams")).toBe(true);
  });
  it("is false for built and unknown pages, with exact matching", () => {
    expect(isSoonHref("/admin/account/password")).toBe(false);
    expect(isSoonHref("/admin/rooms")).toBe(false);
    expect(isSoonHref("/admin/attendance")).toBe(false);
    expect(isSoonHref("/admin/payments")).toBe(false);
    expect(isSoonHref("/admin/payments/collect")).toBe(false);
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
