import { describe, expect, it } from "vitest";
import { canEnterArea, landingFor, postSignInPath, ROLES, type Area, type Role } from "@/lib/roles";

describe("landingFor", () => {
  it("sends a visitor with no actor to /login", () => {
    expect(landingFor(null)).toBe("/login");
  });

  it("sends an actor to their role's home", () => {
    expect(landingFor({ role: "developer" })).toBe("/admin");
    expect(landingFor({ role: "owner" })).toBe("/admin");
    expect(landingFor({ role: "manager" })).toBe("/admin");
    expect(landingFor({ role: "staff" })).toBe("/admin");
    expect(landingFor({ role: "student" })).toBe("/student");
    expect(landingFor({ role: "parent" })).toBe("/parent");
  });
});

describe("postSignInPath", () => {
  it("sends a signed-in actor to their home in their saved language", () => {
    expect(postSignInPath({ role: "manager", locale: "en" })).toBe("/en/admin");
    expect(postSignInPath({ role: "student", locale: "ar" })).toBe("/ar/student");
    expect(postSignInPath({ role: "parent", locale: "en" })).toBe("/en/parent");
  });
});

describe("canEnterArea table", () => {
  const allowed: Record<Area, readonly Role[]> = {
    admin: ["developer", "owner", "manager", "staff"],
    student: ["student"],
    parent: ["parent"],
  };

  for (const area of Object.keys(allowed) as Area[]) {
    for (const role of ROLES) {
      const expected = allowed[area].includes(role);
      it(`${role} ${expected ? "may" : "may not"} enter ${area}`, () => {
        expect(canEnterArea(role, area)).toBe(expected);
      });
    }
  }
});
