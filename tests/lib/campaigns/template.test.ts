import ExcelJS from "exceljs";
import { describe, expect, it } from "vitest";
import ar from "@/i18n/dictionaries/ar.json";
import en from "@/i18n/dictionaries/en.json";
import { parseInternational } from "@/lib/campaigns/international";
import { readSheet } from "@/lib/campaigns/read-sheet";
import { MAX_RECIPIENTS, guessColumns } from "@/lib/campaigns/recipients";
import { TEMPLATE_EXAMPLES, TEMPLATE_FILE_NAME, buildNumbersTemplate } from "@/lib/campaigns/template";

const load = async (bytes: ArrayBuffer) => {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(bytes);
  return wb;
};

const cellsOf = (ws: ExcelJS.Worksheet) => {
  const out: string[] = [];
  ws.eachRow((row) => row.eachCell((cell) => out.push(String(cell.value))));
  return out;
};

describe("the numbers template", () => {
  it("is named saqr-numbers-template.xlsx", () => {
    expect(TEMPLATE_FILE_NAME).toBe("saqr-numbers-template.xlsx");
  });

  it.each([
    ["ar", ar.client.campaigns.template, true],
    ["en", en.client.campaigns.template, false],
  ] as const)("in %s: a Numbers sheet with only the headers, the phone column as text; then how to fill it", async (_l, t, rtl) => {
    const wb = await load(await buildNumbersTemplate(t, { rtl, max: MAX_RECIPIENTS }));
    expect(wb.worksheets.map((w) => w.name)).toEqual([t.sheet, t.howSheet]);

    const [numbers, how] = wb.worksheets;
    expect(numbers.getCell("A1").value).toBe(t.name);
    expect(numbers.getCell("B1").value).toBe(t.phone);
    expect(numbers.getCell("A1").font?.bold).toBe(true);
    expect(numbers.getColumn(2).numFmt).toBe("@");
    expect(numbers.getColumn(1).width).toBeGreaterThanOrEqual(20);
    expect(numbers.getColumn(2).width).toBeGreaterThanOrEqual(18);
    expect(Boolean(numbers.views[0]?.rightToLeft)).toBe(rtl);
    // No example numbers where staff put the real ones.
    expect(numbers.actualRowCount).toBe(1);

    const text = cellsOf(how);
    expect(text).toContain(t.step1);
    expect(text).toContain(t.step3);
    for (const n of TEMPLATE_EXAMPLES) expect(text).toContain(n);
    expect(Boolean(how.views[0]?.rightToLeft)).toBe(rtl);
  });

  it("has an Egyptian example with and without +20, and one with a foreign country code", () => {
    expect(TEMPLATE_EXAMPLES).toEqual(["01012345678", "+201112345678", "+966501234567"]);
  });

  it.each([
    ["ar", ar.client.campaigns.template, true],
    ["en", en.client.campaigns.template, false],
  ] as const)("in %s: filled in and uploaded, sheet 1 is read and both columns are picked", async (_l, t, rtl) => {
    const wb = await load(await buildNumbersTemplate(t, { rtl, max: MAX_RECIPIENTS }));
    const ws = wb.worksheets[0];
    ws.addRow(["Ali", "01012345678"]);
    ws.addRow(["Mona", "+966501234567"]);
    const bytes = (await wb.xlsx.writeBuffer()) as ArrayBuffer;
    const table = await readSheet({ name: "saqr-numbers-template.xlsx", bytes });
    expect(table.headers).toEqual([t.name, t.phone]);
    expect(table.rows).toEqual([
      ["Ali", "01012345678"],
      ["Mona", "+966501234567"],
    ]);
    expect(guessColumns(table.headers, table.rows, parseInternational)).toEqual({ phone: 1, name: 0 });
  });

  it("its headers alone pick both columns (the phone column by its title)", () => {
    for (const t of [ar.client.campaigns.template, en.client.campaigns.template]) {
      expect(guessColumns([t.name, t.phone], [])).toEqual({ phone: 1, name: 0 });
      expect(guessColumns([t.name, t.phone], [["x", ""]])).toEqual({ phone: 1, name: 0 });
    }
  });
});
