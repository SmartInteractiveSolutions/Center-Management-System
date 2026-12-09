import { describe, expect, it } from "vitest";
import { signInTarget } from "@/app/[lang]/login/sign-in-target";

describe("signInTarget", () => {
  it("returns the saved-language home for a script-driven sign-in", () => {
    expect(signInTarget({ role: "staff", locale: "en" }, true)).toEqual({
      redirectTo: "/en/admin",
    });
  });

  it("returns null (call redirect()) without JavaScript", () => {
    expect(signInTarget({ role: "staff", locale: "en" }, false)).toBeNull();
  });

  it("follows the role's area and the saved language", () => {
    expect(signInTarget({ role: "student", locale: "ar" }, true)).toEqual({
      redirectTo: "/ar/student",
    });
    expect(signInTarget({ role: "parent", locale: "en" }, true)).toEqual({
      redirectTo: "/en/parent",
    });
    expect(signInTarget({ role: "developer", locale: "ar" }, true)).toEqual({
      redirectTo: "/ar/admin",
    });
  });
});
