import { describe, expect, it } from "vitest";
import { isReservedAccountUsername } from "@/lib/roles";
import {
  formatStudentCode,
  parentUsername,
  parseScannedCode,
  studentUsername,
  withUsernameSuffix,
} from "@/lib/student-code";

describe("parseScannedCode", () => {
  it.each(["M-000123", "m000123", " M-000123\r\n", "M-٠٠٠١٢٣", "M-۰۰۰۱۲۳", "ة-000123"])(
    "reads %j as M-000123",
    (raw) => {
      expect(parseScannedCode(raw)).toEqual({ prefix: "M", number: 123 });
    },
  );

  it("maps Arabic-layout letters back to Latin", () => {
    expect(parseScannedCode("س-000045")).toEqual({ prefix: "S", number: 45 });
    expect(parseScannedCode("لا-000007")).toEqual({ prefix: "B", number: 7 });
    expect(parseScannedCode("ضصث-000001")).toEqual({ prefix: "QWE", number: 1 });
  });

  it("maps every Arabic-layout key", () => {
    const c = String.fromCharCode;
    const table: Array<[string, string]> = [
      [c(0x0636), "Q"], [c(0x0635), "W"], [c(0x062b), "E"], [c(0x0642), "R"], [c(0x0641), "T"],
      [c(0x063a), "Y"], [c(0x0639), "U"], [c(0x0647), "I"], [c(0x062e), "O"], [c(0x062d), "P"],
      [c(0x0634), "A"], [c(0x0633), "S"], [c(0x064a), "D"], [c(0x0628), "F"], [c(0x0644), "G"],
      [c(0x0627), "H"], [c(0x062a), "J"], [c(0x0646), "K"], [c(0x0645), "L"], [c(0x0626), "Z"],
      [c(0x0621), "X"], [c(0x0624), "C"], [c(0x0631), "V"], [c(0x0644) + c(0x0627), "B"],
      [c(0x0649), "N"], [c(0x0629), "M"],
    ];
    expect(table).toHaveLength(26);
    for (const [arabic, latin] of table) {
      expect(parseScannedCode(`${arabic}-000001`)).toEqual({ prefix: latin, number: 1 });
    }
  });

  it.each(["ß-000123", "M-000123x"])("rejects %j", (raw) => {
    expect(parseScannedCode(raw)).toBeNull();
  });

  it.each(["M-0001234", "M-000000", "MMMM-000001", "hello", "", "M-00012", "-000123", "1-000123"])(
    "rejects %j",
    (raw) => {
      expect(parseScannedCode(raw)).toBeNull();
    },
  );
});

describe("formatStudentCode", () => {
  it("pads to six digits", () => {
    expect(formatStudentCode("S", 4500)).toBe("S-004500");
    expect(formatStudentCode("M", 123)).toBe("M-000123");
  });

  it("round-trips through parseScannedCode", () => {
    for (const n of [1, 999999]) {
      expect(parseScannedCode(formatStudentCode("AB", n))).toEqual({ prefix: "AB", number: n });
    }
  });
});

describe("login names", () => {
  it("builds student and parent usernames", () => {
    expect(studentUsername("M", 123)).toBe("m000123");
    expect(parentUsername("M", "01012345678")).toBe("m01012345678");
  });

  it("suffixes from attempt two", () => {
    expect(withUsernameSuffix("m000123", 1)).toBe("m000123");
    expect(withUsernameSuffix("m000123", 2)).toBe("m000123_2");
    expect(withUsernameSuffix("m000123", 9)).toBe("m000123_9");
  });

  it("refuses attempts outside 1-9", () => {
    expect(() => withUsernameSuffix("m000123", 0)).toThrow(RangeError);
    expect(() => withUsernameSuffix("m000123", 10)).toThrow(RangeError);
  });

  it("generated names are reserved", () => {
    expect(isReservedAccountUsername(studentUsername("M", 123))).toBe(true);
    expect(isReservedAccountUsername(withUsernameSuffix(parentUsername("M", "01012345678"), 3))).toBe(true);
  });
});

describe("isReservedAccountUsername", () => {
  it("flags student and parent shapes", () => {
    expect(isReservedAccountUsername("m000123")).toBe(true);
    expect(isReservedAccountUsername("m01012345678_2")).toBe(true);
  });
  it("leaves ordinary staff names", () => {
    expect(isReservedAccountUsername("ali2024")).toBe(false);
    expect(isReservedAccountUsername("mona.staff")).toBe(false);
  });
});
