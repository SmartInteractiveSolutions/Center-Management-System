import { describe, expect, it } from "vitest";
import { buildRecipients, guessColumns, toCampaignMobile } from "@/lib/campaigns/recipients";

describe("toCampaignMobile", () => {
  it.each<[unknown, string | null]>([
    ["1012345678", "01012345678"],
    ["201012345678", "01012345678"],
    ["+20 101 234 5678", "01012345678"],
    ["0020 101-234-5678", "01012345678"],
    ["(010) 1234 5678", "01012345678"],
    ["٠١٠١٢٣٤٥٦٧٨", "01012345678"],
    ["1.012345678E9", "01012345678"],
    ["1.012345678e+9", "01012345678"],
    ["1012345678.0", "01012345678"],
    [1012345678, "01012345678"],
    [1.012345678e9, "01012345678"],
    ["01012345678", "01012345678"],
    ["  01112345678 ", "01112345678"],
    ["035500161", null],
    ["+447700900123", null],
    ["01312345678", null],
    ["", null],
    ["   ", null],
    [null, null],
    [undefined, null],
    [NaN, null],
    [1.5, null],
    ["1.01E+09", null],
    ["1.0123E9", null],
    ["010.1234.5678", "01012345678"],
    ["+20.101.234.5678", "01012345678"],
    ["1012345.678", null],
    ["10.12345678", null],
  ])("%j -> %j", (raw, expected) => {
    expect(toCampaignMobile(raw)).toBe(expected);
  });
});

describe("guessColumns", () => {
  it("picks the phone column out of three and the name header", () => {
    const headers = ["Name", "Notes", "Mobile"];
    const rows = [
      ["Ali", "hello", "1012345678"],
      ["Sara", "x", "+201112345678"],
      ["Omar", "y", "bad"],
    ];
    expect(guessColumns(headers, rows)).toEqual({ phone: 2, name: 0 });
  });

  it("matches name headers as whole words only", () => {
    const rows = [["01012345678", "x"]];
    expect(guessColumns(["phone", "username"], rows).name).toBeNull();
    expect(guessColumns(["phone", "filename"], rows).name).toBeNull();
    expect(guessColumns(["phone", "surname"], rows).name).toBeNull();
    expect(guessColumns(["phone", "First_Name"], rows).name).toBe(1);
    expect(guessColumns(["phone", "Full name"], rows).name).toBe(1);
  });

  it("finds an Arabic name header and returns nulls when nothing fits", () => {
    const arabicName = String.fromCharCode(0x0627, 0x0644, 0x0627, 0x0633, 0x0645);
    expect(guessColumns([arabicName, "x"], [["a", "b"]])).toEqual({ phone: null, name: 0 });
    expect(guessColumns(["a"], [])).toEqual({ phone: null, name: null });
  });
});

describe("buildRecipients", () => {
  it("dedupes, reports reasons and Excel row numbers, trims names", () => {
    const long = "x".repeat(100);
    const table = {
      headers: ["name", "phone"],
      rows: [
        [" Ali ", "01012345678"],
        ["Dup", "+201012345678"],
        ["", ""],
        ["Land", "035500161"],
        [long, "01112345678"],
      ],
    };
    const { recipients, skipped } = buildRecipients(table, { phone: 1, name: 0 });
    expect(recipients).toEqual([
      { mobile: "01012345678", name: "Ali" },
      { mobile: "01112345678", name: "x".repeat(80) },
    ]);
    expect(skipped).toEqual([
      { row: 3, value: "+201012345678", reason: "duplicate" },
      { row: 4, value: "", reason: "empty" },
      { row: 5, value: "035500161", reason: "notMobile" },
    ]);
  });

  it("truncates names by code point without splitting emoji", () => {
    const name = "\u{1F600}".repeat(90);
    const { recipients } = buildRecipients({ headers: ["n", "p"], rows: [[name, "01012345678"]] }, { phone: 1, name: 0 });
    expect(Array.from(recipients[0].name ?? "")).toHaveLength(80);
  });

  it("gives null names without a name column", () => {
    const { recipients } = buildRecipients({ headers: ["p"], rows: [["01012345678"]] }, { phone: 0, name: null });
    expect(recipients).toEqual([{ mobile: "01012345678", name: null }]);
  });
});
