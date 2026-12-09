import { describe, it, expect } from "vitest";
import { areaOf, homePathFor, canEnterArea, isAllCentersRole, canManageBranches, ROLES } from "@/lib/roles";

describe("roles areas", () => {
  it("maps developer/owner/manager/staff to admin", () => {
    expect(areaOf("developer")).toBe("admin");
    expect(areaOf("owner")).toBe("admin");
    expect(areaOf("manager")).toBe("admin");
    expect(areaOf("staff")).toBe("admin");
    expect(areaOf("student")).toBe("student");
    expect(areaOf("parent")).toBe("parent");
  });

  it("gives each role a home path", () => {
    expect(homePathFor("staff")).toBe("/admin");
    expect(homePathFor("owner")).toBe("/admin");
    expect(homePathFor("developer")).toBe("/admin");
    expect(homePathFor("student")).toBe("/student");
    expect(homePathFor("parent")).toBe("/parent");
  });

  it("only lets a role enter its own area", () => {
    expect(canEnterArea("student", "admin")).toBe(false);
    expect(canEnterArea("owner", "student")).toBe(false);
    expect(canEnterArea("developer", "parent")).toBe(false);
    expect(canEnterArea("developer", "admin")).toBe(true);
    expect(canEnterArea("manager", "admin")).toBe(true);
    for (const r of ROLES) expect(canEnterArea(r, areaOf(r))).toBe(true);
  });
});

describe("isAllCentersRole", () => {
  it("is true only for the developer and the owner", () => {
    expect(ROLES).toContain("developer");
    expect(ROLES.filter(isAllCentersRole)).toEqual(["developer", "owner"]);
  });
});

describe("canManageBranches", () => {
  it("is true only for developer and owner", () => {
    for (const r of ROLES) expect(canManageBranches({ role: r })).toBe(r === "developer" || r === "owner");
  });
});
