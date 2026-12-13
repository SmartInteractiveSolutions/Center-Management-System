import ExcelJS from "exceljs";
import { describe, expect, it } from "vitest";
import { readSheet, SheetError } from "@/lib/campaigns/read-sheet";

const enc = (s: string) => new TextEncoder().encode(s).buffer as ArrayBuffer;

describe("readSheet csv", () => {
  it("reads UTF-8 with BOM, semicolons and quoted fields", async () => {
    const table = await readSheet({ name: "a.CSV", bytes: enc('\uFEFFname;phone\n"Ali; Jr";01012345678\r\n"Say ""hi""";0111\n\n') });
    expect(table.headers).toEqual(["name", "phone"]);
    expect(table.rows).toEqual([
      ["Ali; Jr", "01012345678"],
      ['Say "hi"', "0111"],
    ]);
  });

  it("keeps a quoted comma in comma files", async () => {
    const table = await readSheet({ name: "a.csv", bytes: enc('name,phone\n"Ali, Jr",01012345678\n') });
    expect(table.rows).toEqual([["Ali, Jr", "01012345678"]]);
  });

  it("rejects unsupported, empty and oversized files", async () => {
    await expect(readSheet({ name: "a.txt", bytes: enc("a,b\n1,2") })).rejects.toMatchObject({ code: "unsupported" });
    await expect(readSheet({ name: "a.csv", bytes: enc("a,b\n") })).rejects.toBeInstanceOf(SheetError);
    await expect(readSheet({ name: "a.csv", bytes: enc("") })).rejects.toMatchObject({ code: "empty" });
    const big = `phone\n${Array.from({ length: 5001 }, (_, i) => `0101${i}`).join("\n")}`;
    await expect(readSheet({ name: "a.csv", bytes: enc(big) })).rejects.toMatchObject({ code: "tooBig" });
    const ok = `phone\n${Array.from({ length: 5000 }, (_, i) => `0101${i}`).join("\n")}`;
    expect((await readSheet({ name: "a.csv", bytes: enc(ok) })).rows).toHaveLength(5000);
  });
});

describe("readSheet xlsx", () => {
  it("reads the first worksheet with numbers as text", async () => {
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet("One");
    ws.addRow(["name", "phone"]);
    ws.addRow(["Ali", 1012345678]);
    ws.addRow(["Sara", "01112345678"]);
    ws.addRow([]);
    wb.addWorksheet("Two").addRow(["ignored"]);
    const buf = await wb.xlsx.writeBuffer();
    const bytes = buf instanceof ArrayBuffer ? buf : (new Uint8Array(buf).buffer as ArrayBuffer);
    const table = await readSheet({ name: "list.xlsx", bytes });
    expect(table.headers).toEqual(["name", "phone"]);
    expect(table.rows).toEqual([
      ["Ali", "1012345678"],
      ["Sara", "01112345678"],
    ]);
  });

  it("rejects a corrupt xlsx as unsupported", async () => {
    await expect(readSheet({ name: "x.xlsx", bytes: enc("not a zip") })).rejects.toMatchObject({ code: "unsupported" });
  });
});
