import {
  BinaryBitmap,
  Code128Reader,
  GlobalHistogramBinarizer,
  HybridBinarizer,
  QRCodeReader,
  RGBLuminanceSource,
} from "@zxing/library";
import { describe, expect, it } from "vitest";
import { barRuns, code128Bars, qrModules, qrRuns } from "@/lib/cards/codes";

const DARK = 0;
const LIGHT = 255;

/** The QR as a luminance bitmap: `px` per module, `quiet` light modules around it, then `border` dark modules. */
function qrBitmap(modules: boolean[][], px: number, quiet: number, border = 0): RGBLuminanceSource {
  const n = modules.length;
  const side = (n + 2 * quiet + 2 * border) * px;
  const lum = new Uint8ClampedArray(side * side).fill(DARK);
  const lightFrom = border * px;
  const lightTo = side - border * px;
  for (let y = lightFrom; y < lightTo; y++) lum.fill(LIGHT, y * side + lightFrom, y * side + lightTo);
  const origin = (border + quiet) * px;
  for (let r = 0; r < n; r++)
    for (let c = 0; c < n; c++)
      if (modules[r][c])
        for (let dy = 0; dy < px; dy++) {
          const row = (origin + r * px + dy) * side;
          lum.fill(DARK, row + origin + c * px, row + origin + (c + 1) * px);
        }
  return new RGBLuminanceSource(lum, side, side);
}

/** The bars as a few identical rows: `px` per module, 10 light modules either side. */
function barsBitmap(bars: string, px: number, rows = 8): RGBLuminanceSource {
  const quiet = 10 * px;
  const width = bars.length * px + 2 * quiet;
  const lum = new Uint8ClampedArray(width * rows).fill(LIGHT);
  for (let y = 0; y < rows; y++)
    for (let i = 0; i < bars.length; i++)
      if (bars[i] === "1") lum.fill(DARK, y * width + quiet + i * px, y * width + quiet + (i + 1) * px);
  return new RGBLuminanceSource(lum, width, rows);
}

const LOGIN = "https://saqr.example/ar/login";
const LINKS = "https://saqr.example/ar/links";

describe("qrModules", () => {
  it("is a square grid of 21×21 or more", () => {
    const m = qrModules(LOGIN);
    expect(m.length).toBeGreaterThanOrEqual(21);
    for (const row of m) expect(row).toHaveLength(m.length);
  });

  it("decodes to exactly the URL with a standard 4-module quiet zone", () => {
    for (const url of [LOGIN, LINKS]) {
      const bitmap = new BinaryBitmap(new HybridBinarizer(qrBitmap(qrModules(url), 4, 4)));
      expect(new QRCodeReader().decode(bitmap).getText()).toBe(url);
    }
  });

  it("the decoder really reads the modules: another URL's grid gives that URL, a blank one nothing", () => {
    const other = new BinaryBitmap(new HybridBinarizer(qrBitmap(qrModules(LINKS), 4, 4)));
    expect(new QRCodeReader().decode(other).getText()).toBe(LINKS);
    const blank = qrModules(LOGIN).map((row) => row.map(() => false));
    expect(() => new QRCodeReader().decode(new BinaryBitmap(new HybridBinarizer(qrBitmap(blank, 4, 4))))).toThrow();
  });

  it("still decodes in the card's white plate: 4 light modules, then the espresso back", () => {
    const bitmap = new BinaryBitmap(new HybridBinarizer(qrBitmap(qrModules(LINKS), 4, 4, 6)));
    expect(new QRCodeReader().decode(bitmap).getText()).toBe(LINKS);
  });

  it("uses error correction M or better: a URL of 32 characters needs version 3 (29 modules)", () => {
    // At L, version 2 (25 modules) holds 32 bytes; at M it holds only 26, so version 3 it is.
    expect(qrModules("https://saqr-center.com/ar/login")).toHaveLength(29);
  });
});

describe("qrRuns and barRuns", () => {
  it("cover exactly the dark modules and the bars", () => {
    const modules = qrModules(LOGIN);
    const rebuilt = modules.map((row) => row.map(() => false));
    for (const { row, col, length } of qrRuns(modules)) for (let i = 0; i < length; i++) rebuilt[row][col + i] = true;
    expect(rebuilt).toEqual(modules);

    const bars = code128Bars("M-000123");
    const drawn = Array.from(bars, () => "0");
    for (const { start, length } of barRuns(bars)) drawn.fill("1", start, start + length);
    expect(drawn.join("")).toBe(bars);
  });
});

describe("code128Bars", () => {
  it("starts with Start B and ends with the stop pattern", () => {
    const bars = code128Bars("M-000123");
    expect(bars).toMatch(/^[01]+$/);
    expect(bars.startsWith("11010010000")).toBe(true);
    expect(bars.endsWith("1100011101011")).toBe(true);
    expect((bars.length - 13) % 11).toBe(0);
  });

  it.each(["M-000123", "ABC-999999", "Z-000001"])("decodes %s back to the same text", (code) => {
    const bitmap = new BinaryBitmap(new GlobalHistogramBinarizer(barsBitmap(code128Bars(code), 3)));
    expect(new Code128Reader().decode(bitmap).getText()).toBe(code);
  });
});
