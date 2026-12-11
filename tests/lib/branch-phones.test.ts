import { describe, expect, it } from "vitest";
import { splitBranchPhones } from "@/lib/phone";
import { firstBranchPhone } from "@/server/students/cards";

const digits = (raw: string | null) => splitBranchPhones(raw).map((p) => p.digits);

describe("splitBranchPhones", () => {
  it("joins an area code before a slash: 03/5500161 is one number", () => {
    expect(splitBranchPhones("03/5500161")).toEqual([{ text: "03/5500161", digits: "035500161" }]);
    expect(digits("035500161")).toEqual(["035500161"]);
    expect(digits("02/27000000, 01000000001")).toEqual(["0227000000", "01000000001"]);
  });

  it("splits two mobiles on a slash", () => {
    expect(splitBranchPhones("01500808467 / 01208843338")).toEqual([
      { text: "01500808467", digits: "01500808467" },
      { text: "01208843338", digits: "01208843338" },
    ]);
  });

  it("splits on a spaced dash, comma, Arabic comma, semicolons, bar and newlines", () => {
    const a = "01000000001";
    const b = "01100000002";
    const arComma = String.fromCharCode(0x060c);
    const arSemi = String.fromCharCode(0x061b);
    for (const sep of [" - ", ",", arComma, ";", arSemi, "|", "\n", "\r\n"]) {
      expect(digits(`${a}${sep}${b}`), JSON.stringify(sep)).toEqual([a, b]);
    }
  });

  it("reads Arabic-Indic and Persian digits as Western digits, keeping the text as typed", () => {
    const arabic = String.fromCharCode(...[0, 1, 0, 1, 2, 3, 4, 5, 6, 7, 8].map((n) => 0x0660 + n));
    const persian = String.fromCharCode(...[0, 1, 1, 1, 2, 3, 4, 5, 6, 7, 8].map((n) => 0x06f0 + n));
    expect(splitBranchPhones(arabic)).toEqual([{ text: arabic, digits: "01012345678" }]);
    expect(splitBranchPhones(persian)).toEqual([{ text: persian, digits: "01112345678" }]);
  });

  it("drops junk pieces and numbers outside 8-15 digits", () => {
    expect(splitBranchPhones(null)).toEqual([]);
    expect(splitBranchPhones("")).toEqual([]);
    expect(digits("call us, 123, 1234567, 01000000001, 1234567890123456")).toEqual(["01000000001"]);
  });
});

describe("firstBranchPhone", () => {
  it("uses the same splitting: a spaced dash, and an area-code slash", () => {
    expect(firstBranchPhone("01000000001 - 01100000002")).toBe("01000000001");
    expect(firstBranchPhone("03/5500161")).toBe("035500161");
    expect(firstBranchPhone("hello")).toBeNull();
    expect(firstBranchPhone(null)).toBeNull();
  });
});
