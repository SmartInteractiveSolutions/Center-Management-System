import { describe, expect, it } from "vitest";
import { isReservedAccountUsername, isValidUsername } from "@/lib/roles";
import { usernameBaseFromEmail, usernameCandidate } from "@/lib/staff-username";

describe("usernameBaseFromEmail", () => {
  it.each([
    ["esraa@saqr.com", "esraa"],
    ["Esraa.Ali@Saqr.com", "esraa.ali"],
    ["mona_2@saqr.com", "mona_2"],
    ["mohamed-ali+desk@saqr.com", "mohamed_ali_desk"],
    ["سارة.s@saqr.com", "_.s"],
  ])("cleans %j to %j", (email, base) => {
    expect(usernameBaseFromEmail(email)).toBe(base);
    expect(isValidUsername(usernameBaseFromEmail(email))).toBe(true);
  });

  it("pads a short local part to the minimum length", () => {
    expect(usernameBaseFromEmail("a@saqr.com")).toBe("a__");
    expect(usernameBaseFromEmail("ab@saqr.com")).toBe("ab_");
  });

  it("uses a neutral stem when nothing usable is left", () => {
    expect(usernameBaseFromEmail("سارة@saqr.com")).toBe("staff");
    expect(usernameBaseFromEmail("++@saqr.com")).toBe("staff");
  });

  it("trims a long local part to 30 characters", () => {
    const base = usernameBaseFromEmail(`${"x".repeat(64)}@saqr.com`);
    expect(base).toBe("x".repeat(30));
    expect(isValidUsername(base)).toBe(true);
  });

  it("never yields a student or parent login shape", () => {
    for (const email of ["m000123@saqr.com", "M01012345678@saqr.com", "m000123_2@saqr.com", "abc123456@x.com"]) {
      const base = usernameBaseFromEmail(email);
      expect(isReservedAccountUsername(base), base).toBe(false);
      expect(isValidUsername(base), base).toBe(true);
    }
    expect(usernameBaseFromEmail("m000123@saqr.com")).toBe("m000123_staff");
  });
});

describe("usernameCandidate", () => {
  it("is the base first, then a numeric suffix", () => {
    expect(usernameCandidate("esraa", 1)).toBe("esraa");
    expect(usernameCandidate("esraa", 2)).toBe("esraa2");
    expect(usernameCandidate("esraa", 12)).toBe("esraa12");
  });

  it("separates the suffix from a base that ends in a digit", () => {
    expect(usernameCandidate("mona2", 2)).toBe("mona2_2");
    // Glued on, "ab12345" + "2" would read as a reserved student-like login.
    expect(usernameCandidate("ab12345", 2)).toBe("ab12345_2");
    expect(isReservedAccountUsername(usernameCandidate("ab12345", 2))).toBe(false);
  });

  it("stays within 30 characters", () => {
    const base = "x".repeat(30);
    expect(usernameCandidate(base, 2)).toBe(`${"x".repeat(29)}2`);
    expect(usernameCandidate(base, 100)).toBe(`${"x".repeat(27)}100`);
    for (let n = 1; n < 200; n++) expect(isValidUsername(usernameCandidate(base, n))).toBe(true);
  });

  it("never yields a reserved shape from a non-reserved base", () => {
    for (const email of ["ab12345@x.com", "m00012@x.com", "m000123@x.com", "esraa@x.com", "a1@x.com"]) {
      const base = usernameBaseFromEmail(email);
      for (let n = 1; n < 50; n++) {
        const candidate = usernameCandidate(base, n);
        expect(isReservedAccountUsername(candidate), candidate).toBe(false);
        expect(isValidUsername(candidate), candidate).toBe(true);
      }
    }
  });
});
