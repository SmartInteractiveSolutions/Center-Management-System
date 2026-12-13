import { describe, expect, it } from "vitest";
import {
  MAX_RECIPIENTS,
  MAX_TYPED_LINES,
  buildRecipients,
  checkCampaignMobile,
  combineRecipients,
  guessColumns,
  parseTypedNumbers,
  toCampaignMobile,
} from "@/lib/campaigns/recipients";
import { parseInternational } from "@/lib/campaigns/international";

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

describe("numbers from other countries", () => {
  // The server's parser, imported normally; the browser loads the same one with a dynamic import.
  const intl = parseInternational;

  it.each<[string, string]>([
    ["+966 50 123 4567", "+966501234567"],
    ["00971501234567", "+971501234567"],
    ["+971-50-123-4567", "+971501234567"],
    ["(+44) 7911 123456", "+447911123456"],
    ["٠٠٩٦٦٥٠١٢٣٤٥٦٧", "+966501234567"],
  ])("%j with its country code -> %j", (raw, expected) => {
    expect(checkCampaignMobile(raw, intl)).toEqual({ ok: true, mobile: expected });
    expect(toCampaignMobile(raw, intl)).toBe(expected);
  });

  it.each<[string, string]>([
    ["+20 101 234 5678", "01012345678"],
    ["00201012345678", "01012345678"],
    ["0020 101-234-5678", "01012345678"],
    ["201012345678", "01012345678"],
    ["1012345678", "01012345678"],
  ])("Egyptian codes stay Egyptian: %j -> %j, never +20", (raw, expected) => {
    expect(toCampaignMobile(raw, intl)).toBe(expected);
  });

  it("a +20 / 0020 number that isn't an Egyptian mobile is refused as Egyptian, never kept as +20", () => {
    expect(checkCampaignMobile("+20225551234", intl)).toEqual({ ok: false, reason: "notMobile" });
    expect(checkCampaignMobile("0020225551234", intl)).toEqual({ ok: false, reason: "notMobile" });
  });

  it.each(["966501234567", "971501234567", "447911123456", "12025550123"])(
    "%j without + or 00 asks for the country code",
    (raw) => {
      expect(checkCampaignMobile(raw, intl)).toEqual({ ok: false, reason: "noCountryCode" });
      expect(toCampaignMobile(raw, intl)).toBeNull();
    },
  );

  it.each(["+9665012345", "+96650123456789", "00966 50 12", "+447700900123", "+1234"])(
    "%j with a code but the wrong length or range is not a valid number there",
    (raw) => {
      expect(checkCampaignMobile(raw, intl)).toEqual({ ok: false, reason: "badInternational" });
    },
  );

  it("Egyptian landlines and junk are still not a mobile", () => {
    for (const raw of ["0223456789", "035500161", "not a number", "", "+", "+abc"]) {
      expect(checkCampaignMobile(raw, intl).ok, raw).toBe(false);
    }
    expect(checkCampaignMobile("0223456789", intl)).toEqual({ ok: false, reason: "notMobile" });
    expect(checkCampaignMobile("not a number", intl)).toEqual({ ok: false, reason: "notMobile" });
  });

  it("without the parser a foreign number is refused, never let through", () => {
    expect(toCampaignMobile("+966501234567")).toBeNull();
    expect(toCampaignMobile("01012345678")).toBe("01012345678");
  });

  it("guessColumns counts international numbers as phones", () => {
    const rows = [
      ["Ali", "+966501234567"],
      ["Sara", "00971501234567"],
      ["Omar", "01012345678"],
    ];
    expect(guessColumns(["name", "phone"], rows, intl)).toEqual({ phone: 1, name: 0 });
  });

  it("the file's rows keep international numbers and name the new reasons", () => {
    const { recipients, skipped } = buildRecipients(
      {
        headers: ["name", "phone"],
        rows: [
          ["Ali", "+966 50 123 4567"],
          ["Sara", "966501234567"],
          ["Omar", "+9665012"],
        ],
      },
      { phone: 1, name: 0 },
      intl,
    );
    expect(recipients).toEqual([{ mobile: "+966501234567", name: "Ali" }]);
    expect(skipped).toEqual([
      { row: 3, value: "966501234567", reason: "noCountryCode" },
      { row: 4, value: "+9665012", reason: "badInternational" },
    ]);
  });
});

describe("typed numbers", () => {
  const intl = parseInternational;
  const comma = String.fromCharCode(0x060c);
  const ahmed = String.fromCharCode(0x0623, 0x062d, 0x0645, 0x062f);

  it("reads one recipient a line, the name before or after the number, any separator", () => {
    const text = [
      `01012345678 ${ahmed}`,
      `${ahmed}${comma} +201112345678`,
      "+966 50 123 4567",
      "Sara, 01212345678",
      "Omar - 01512345678",
      "01012345670-Mona Ali",
      "Nour\t01112345670",
    ].join("\n");
    const { recipients, skipped } = parseTypedNumbers(text, intl);
    expect(skipped).toEqual([]);
    expect(recipients).toEqual([
      { mobile: "01012345678", name: ahmed },
      { mobile: "01112345678", name: ahmed },
      { mobile: "+966501234567", name: null },
      { mobile: "01212345678", name: "Sara" },
      { mobile: "01512345678", name: "Omar" },
      { mobile: "01012345670", name: "Mona Ali" },
      { mobile: "01112345670", name: "Nour" },
    ]);
  });

  it("a row pasted from Excel: tabs separate the cells; the name is the cell next to the number", () => {
    const { recipients } = parseTypedNumbers("1\tNour Hassan\t010 1234 5678\tGrade 3\nMona\t+971501234567", intl);
    expect(recipients).toEqual([
      { mobile: "01012345678", name: "Nour Hassan" },
      { mobile: "+971501234567", name: "Mona" },
    ]);
  });

  it("ignores blank lines; skipped lines carry their line number and are marked typed", () => {
    const text = "\n01012345678\n   \n966501234567 Ali\nSara\n01012345678 again\r\n+9665012\n";
    const { recipients, skipped } = parseTypedNumbers(text, intl);
    expect(recipients).toEqual([{ mobile: "01012345678", name: null }]);
    expect(skipped).toEqual([
      { row: 4, value: "966501234567 Ali", reason: "noCountryCode", typed: true },
      { row: 5, value: "Sara", reason: "notMobile", typed: true },
      { row: 6, value: "01012345678 again", reason: "duplicate", typed: true },
      { row: 7, value: "+9665012", reason: "badInternational", typed: true },
    ]);
    expect(parseTypedNumbers("  \n\n", intl)).toEqual({ recipients: [], skipped: [], tooMany: false, typedCut: false });
  });

  it("cuts typed names to 80 characters", () => {
    const { recipients } = parseTypedNumbers(`01012345678 ${"x".repeat(100)}`, intl);
    expect(recipients[0].name).toBe("x".repeat(80));
  });
});

describe("typed lines: short digit groups next to the number", () => {
  const intl = parseInternational;
  const group = String.fromCharCode(0x0645, 0x062c, 0x0645, 0x0648, 0x0639, 0x0629);
  const one = (line: string) => parseTypedNumbers(line, intl);

  it.each<[string, string, string | null]>([
    [`${group} 2 01012345678`, "01012345678", `${group} 2`],
    ["Grade 3 01012345678", "01012345678", "Grade 3"],
    ["G1 01012345678", "01012345678", "G1"],
    ["01012345678 - 2", "01012345678", null],
    ["01012345678 2 Ali", "01012345678", "2 Ali"],
  ])("%j keeps the number apart from the short group", (line, mobile, name) => {
    expect(one(line)).toEqual({ recipients: [{ mobile, name }], skipped: [], tooMany: false, typedCut: false });
  });

  it("never merges a trailing short group into a foreign number that would still be valid", () => {
    expect(parseInternational("+436641234562")).toBe("+436641234562"); // valid on its own: the risk
    expect(one("+43 664 123456 2").recipients).toEqual([{ mobile: "+43664123456", name: null }]);
  });

  it("refuses a line whose number reads two valid ways when the group next to the short one is short too", () => {
    expect(parseInternational("+4366412345678")).toBe("+4366412345678");
    expect(parseInternational("+43664123456")).toBe("+43664123456");
    expect(one("+43 664 123 456 78")).toEqual({
      recipients: [],
      skipped: [{ row: 1, value: "+43 664 123 456 78", reason: "badInternational", typed: true }],
      tooMany: false,
      typedCut: false,
    });
  });

  it("never drops the country code group to make a number valid", () => {
    expect(one("+44 1012 345678").recipients).toEqual([]);
  });

  it("a line with no valid reading is skipped with the whole number's reason", () => {
    expect(one("Grade 3 966501234567").skipped).toEqual([
      { row: 1, value: "Grade 3 966501234567", reason: "noCountryCode", typed: true },
    ]);
  });
});

describe("typed lines: the name", () => {
  const intl = parseInternational;
  it.each<[string, string | null]>([
    ["1\t01012345678\tAhmed", "Ahmed"],
    ["(01012345678) Ahmed", "Ahmed"],
    ["01012345678 (Ahmed)", "Ahmed"],
    ['"Mona" 01012345678', "Mona"],
    ["[Omar] - 01012345678", "Omar"],
    ["01012345678 - 2 - 3", null],
    ["7\t01012345678\t9", null],
  ])("%j -> %j", (line, name) => {
    expect(parseTypedNumbers(line, intl).recipients).toEqual([{ mobile: "01012345678", name }]);
  });
});

describe("+20 followed by the number with its 0", () => {
  it.each(["+20 01012345678", "+2001012345678", "0020 01012345678", "002001012345678"])("%j is Egyptian", (raw) => {
    expect(toCampaignMobile(raw, parseInternational)).toBe("01012345678");
  });
});

describe("without the international parser (it failed to load)", () => {
  it("Egyptian numbers still work; foreign ones are skipped with a reason", () => {
    const { recipients, skipped } = parseTypedNumbers("01012345678\n+966501234567\n966501234567");
    expect(recipients).toEqual([{ mobile: "01012345678", name: null }]);
    expect(skipped.map((x) => x.reason)).toEqual(["badInternational", "noCountryCode"]);
  });
});

describe("a very long typed box", () => {
  it("reads up to 2 × 5,000 non-empty lines and says it left the rest out", () => {
    const line = (i: number) => `010${String(i).padStart(8, "0")}`;
    const exact = Array.from({ length: MAX_TYPED_LINES }, (_, i) => line(i)).join("\n\n");
    expect(parseTypedNumbers(exact).typedCut).toBe(false);
    const over = parseTypedNumbers(`${exact}\n${line(MAX_TYPED_LINES)}`);
    expect(over.typedCut).toBe(true);
    expect(over.recipients).toHaveLength(MAX_TYPED_LINES);
    expect(MAX_TYPED_LINES).toBe(2 * MAX_RECIPIENTS);
  });
});

describe("combineRecipients", () => {
  const intl = parseInternational;
  const table = {
    headers: ["name", "phone"],
    rows: [
      ["Ali", "01012345678"],
      ["Sara", "+966501234567"],
    ],
  };

  it("adds the typed numbers after the file's; a duplicate across both is dropped, the file's wins", () => {
    const { recipients, skipped, tooMany } = combineRecipients(
      { table, cols: { phone: 1, name: 0 } },
      "+20 101 234 5678 Other\n00966 50 123 4567\n01112345678 Mona",
      intl,
    );
    expect(recipients).toEqual([
      { mobile: "01012345678", name: "Ali" },
      { mobile: "+966501234567", name: "Sara" },
      { mobile: "01112345678", name: "Mona" },
    ]);
    expect(skipped).toEqual([
      { row: 1, value: "+20 101 234 5678 Other", reason: "duplicate", typed: true },
      { row: 2, value: "00966 50 123 4567", reason: "duplicate", typed: true },
    ]);
    expect(tooMany).toBe(false);
  });

  it("either part may be missing", () => {
    expect(combineRecipients(null, "01012345678", intl).recipients).toEqual([{ mobile: "01012345678", name: null }]);
    expect(combineRecipients({ table, cols: { phone: 1, name: null } }, "", intl).recipients).toHaveLength(2);
    expect(combineRecipients(null, "", intl)).toEqual({ recipients: [], skipped: [], tooMany: false, typedCut: false });
  });

  it("the 5,000 cap covers the file and the typed numbers together", () => {
    const rows = Array.from({ length: MAX_RECIPIENTS - 1 }, (_, i) => [`010${String(i).padStart(8, "0")}`]);
    const file = { table: { headers: ["phone"], rows }, cols: { phone: 0, name: null } };
    expect(combineRecipients(file, "01112345678", intl)).toMatchObject({ tooMany: false });
    expect(combineRecipients(file, "01112345678", intl).recipients).toHaveLength(MAX_RECIPIENTS);
    const over = combineRecipients(file, "01112345678\n01212345678", intl);
    expect(over.recipients).toHaveLength(MAX_RECIPIENTS + 1);
    expect(over.tooMany).toBe(true);
    // A duplicate of a file number doesn't count toward the cap.
    expect(combineRecipients(file, "01112345678\n01000000000", intl).tooMany).toBe(false);
  });
});
