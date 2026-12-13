import { interpolate } from "@/i18n/interpolate";

/** What the builder's «نزّل ملف مثال» downloads. */
export const TEMPLATE_FILE_NAME = "saqr-numbers-template.xlsx";

/** The example numbers on the instructions sheet: Egyptian without and with +20, and one from abroad. */
export const TEMPLATE_EXAMPLES = ["01012345678", "+201112345678", "+966501234567"] as const;

/** The template's words, from the dictionary (`client.campaigns.template`). */
export type TemplateCopy = {
  sheet: string;
  name: string;
  phone: string;
  howSheet: string;
  step1: string;
  step2: string;
  step3: string;
  step4: string;
  examples: string;
  exampleEgypt: string;
  exampleEgyptCode: string;
  exampleAbroad: string;
};

/**
 * The numbers template as an .xlsx, built where it runs (exceljs is loaded on demand):
 * - sheet 1 holds only the name and phone titles (bold), with the phone column formatted as
 *   text so Excel keeps a leading 0. No example rows here, so nobody messages one by mistake;
 * - sheet 2 says how to fill it in, with example rows.
 * Both sheets read right to left in Arabic. The upload reads sheet 1 and picks both columns.
 */
export async function buildNumbersTemplate(t: TemplateCopy, opts: { rtl: boolean; max: number | string }): Promise<ArrayBuffer> {
  const { default: ExcelJS } = await import("exceljs");
  const workbook = new ExcelJS.Workbook();
  const views = [{ rightToLeft: opts.rtl }];

  const numbers = workbook.addWorksheet(t.sheet, { views });
  numbers.columns = [
    { header: t.name, width: 30 },
    { header: t.phone, width: 22, style: { numFmt: "@" } },
  ];
  numbers.getRow(1).font = { bold: true };

  const how = workbook.addWorksheet(t.howSheet, { views });
  how.columns = [
    { width: 44, style: { alignment: { wrapText: true, vertical: "top" } } },
    { width: 22, style: { numFmt: "@" } },
  ];
  for (const step of [t.step1, t.step2, t.step3, interpolate(t.step4, { max: opts.max })]) {
    const row = how.addRow([step]);
    how.mergeCells(row.number, 1, row.number, 2);
  }
  how.addRow([]);
  how.addRow([t.examples]).font = { bold: true };
  how.addRow([t.name, t.phone]).font = { bold: true };
  const labels = [t.exampleEgypt, t.exampleEgyptCode, t.exampleAbroad];
  TEMPLATE_EXAMPLES.forEach((n, i) => how.addRow([labels[i], n]));

  return (await workbook.xlsx.writeBuffer()) as ArrayBuffer;
}
