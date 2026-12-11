import {
  BinaryBitmap,
  Code128Reader,
  GlobalHistogramBinarizer,
  HybridBinarizer,
  QRCodeReader,
  RGBLuminanceSource,
} from "@zxing/library";
import { PDFDocument, PDFName, PDFRawStream, decodePDFRawStream, type PDFPage } from "pdf-lib";

/** Every image XObject in the file (an SMask would count too). */
export function imageCount(doc: PDFDocument): number {
  return doc.context
    .enumerateIndirectObjects()
    .filter(([, obj]) => obj instanceof PDFRawStream && obj.dict.get(PDFName.of("Subtype")) === PDFName.of("Image"))
    .length;
}

/** A page's drawing operators, inflated. */
export function contentOf(page: PDFPage): string {
  const streams: PDFRawStream[] = [];
  const contents = page.node.Contents();
  if (!contents) return "";
  const items = "asArray" in contents ? contents.asArray() : [contents];
  for (const ref of items) {
    const s = page.doc.context.lookup(ref);
    if (s instanceof PDFRawStream) streams.push(s);
  }
  return streams.map((s) => new TextDecoder().decode(decodePDFRawStream(s).decode())).join("\n");
}

/** A rectangle as the PDF draws it: x, y (bottom-left, upwards), width, height, in points. */
export type Rect = [number, number, number, number];

/** Each filled group of `re` rectangles on the page, in drawing order (a QR, the bars…). */
export function fillGroups(page: PDFPage): Rect[][] {
  return contentOf(page)
    .split(/\bf\b/)
    .map((chunk) =>
      [...chunk.matchAll(/(-?[\d.]+) (-?[\d.]+) (-?[\d.]+) (-?[\d.]+) re\b/g)].map((m) => m.slice(1, 5).map(Number) as Rect),
    )
    .filter((rects) => rects.length > 0);
}

const SCALE = 6; // bitmap pixels per point

/** The rectangles, dark on a white page, as a luminance bitmap of the whole page. */
function raster(page: PDFPage, rects: Rect[]): RGBLuminanceSource {
  const width = Math.ceil(page.getWidth() * SCALE);
  const height = Math.ceil(page.getHeight() * SCALE);
  const lum = new Uint8ClampedArray(width * height).fill(255);
  for (const [x, y, w, h] of rects) {
    // PDF y grows upwards; the bitmap's rows grow downwards.
    const top = Math.round((page.getHeight() - y - h) * SCALE);
    const bottom = Math.round((page.getHeight() - y) * SCALE);
    for (let row = top; row < bottom; row++)
      lum.fill(0, row * width + Math.round(x * SCALE), row * width + Math.round((x + w) * SCALE));
  }
  return new RGBLuminanceSource(lum, width, height);
}

/** The text a group of QR modules, as placed on the page, scans to. */
export function decodeQr(page: PDFPage, rects: Rect[]): string {
  return new QRCodeReader().decode(new BinaryBitmap(new HybridBinarizer(raster(page, rects)))).getText();
}

/** The text a group of Code 128 bars, as placed on the page, scans to. */
export function decodeBars(page: PDFPage, rects: Rect[]): string {
  return new Code128Reader().decode(new BinaryBitmap(new GlobalHistogramBinarizer(raster(page, rects)))).getText();
}

/** A group's bounding box in points: left, bottom, right, top. */
export function bounds(rects: Rect[]): { left: number; bottom: number; right: number; top: number } {
  return {
    left: Math.min(...rects.map(([x]) => x)),
    bottom: Math.min(...rects.map(([, y]) => y)),
    right: Math.max(...rects.map(([x, , w]) => x + w)),
    top: Math.max(...rects.map(([, y, , h]) => y + h)),
  };
}
