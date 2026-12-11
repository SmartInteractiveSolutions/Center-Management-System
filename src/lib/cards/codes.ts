import { CODE128 } from "jsbarcode/bin/barcodes/CODE128/index.js";
import qrcode from "qrcode-generator";

/**
 * The card's codes as plain data, so the PDF draws them as vectors. Pure (browser and node).
 * The front's Code 128 holds exactly the ID text (`M-000123`); the back's two QRs hold the
 * sign-in and links URLs.
 */

/** A QR's modules, `true` = dark: automatic version, error correction M (as the mockup). */
export function qrModules(text: string): boolean[][] {
  const qr = qrcode(0, "M");
  qr.addData(text);
  qr.make();
  const n = qr.getModuleCount();
  return Array.from({ length: n }, (_, r) => Array.from({ length: n }, (_, c) => qr.isDark(r, c)));
}

/** The Code 128 modules as `1`/`0` (bar/space), start and stop included, as JsBarcode encodes it. */
export function code128Bars(text: string): string {
  const barcode = new CODE128(text, {});
  if (!barcode.valid()) throw new RangeError("Code 128 takes ASCII only");
  return barcode.encode().data;
}

/** Each row's runs of dark modules, so a QR is a few dozen rectangles rather than hundreds. */
export function qrRuns(modules: boolean[][]): { row: number; col: number; length: number }[] {
  const runs: { row: number; col: number; length: number }[] = [];
  modules.forEach((line, row) => {
    let col = 0;
    while (col < line.length) {
      if (!line[col]) {
        col++;
        continue;
      }
      const start = col;
      while (col < line.length && line[col]) col++;
      runs.push({ row, col: start, length: col - start });
    }
  });
  return runs;
}

/** Each bar: where it starts and how many modules wide it is. */
export function barRuns(bars: string): { start: number; length: number }[] {
  return [...bars.matchAll(/1+/g)].map((m) => ({ start: m.index, length: m[0].length }));
}
