import {
  BinaryBitmap,
  Code128Reader,
  GlobalHistogramBinarizer,
  HybridBinarizer,
  QRCodeReader,
  RGBLuminanceSource,
} from "@zxing/library";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { PDFDocument, PDFName, PDFRawStream, decodePDFRawStream, type PDFPage } from "pdf-lib";
import { describe, expect, it } from "vitest";
import { buildBackPdf, buildCardPdf, buildFrontPdf } from "@/lib/cards/build-pdf";
import { tinyPng } from "../../helpers/png";

/** Every image XObject in the file (an SMask would count too). */
function imageCount(doc: PDFDocument): number {
  return doc.context
    .enumerateIndirectObjects()
    .filter(([, obj]) => obj instanceof PDFRawStream && obj.dict.get(PDFName.of("Subtype")) === PDFName.of("Image"))
    .length;
}

/** A page's drawing operators, inflated. */
function contentOf(page: PDFPage): string {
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

const PAGE = { width: 254, height: 164.4 };

/** The ID's font, as the browser fetches it from /fonts. */
const idFont = new Uint8Array(readFileSync(join(process.cwd(), "public/fonts/Geist-Regular.ttf")));

type Dict = { get: (n: PDFName) => unknown };
const dicts = (doc: PDFDocument) =>
  doc.context
    .enumerateIndirectObjects()
    .map(([, obj]) => (obj instanceof PDFRawStream ? obj.dict : obj))
    .filter((obj): obj is typeof obj & Dict => "get" in obj && typeof (obj as Dict).get === "function");

describe("buildBackPdf", () => {
  it("makes one CR80+bleed page per code and embeds the static back once", async () => {
    const bytes = await buildBackPdf({ codes: ["M-000001", "M-000002", "M-000003"], staticBackPng: tinyPng(), idFont });
    const doc = await PDFDocument.load(bytes);
    expect(doc.getPageCount()).toBe(3);
    for (const page of doc.getPages()) {
      const { width, height } = page.getSize();
      expect(Math.abs(width - PAGE.width)).toBeLessThanOrEqual(0.5);
      expect(Math.abs(height - PAGE.height)).toBeLessThanOrEqual(0.5);
    }
    expect(imageCount(doc)).toBe(1);
  });

  it("draws vector QR modules, bars and the ID in an embedded subset of Geist, filled and stroked", async () => {
    const doc = await PDFDocument.load(await buildBackPdf({ codes: ["M-000123"], staticBackPng: tinyPng(), idFont }));
    const ops = contentOf(doc.getPage(0));
    expect(ops).toMatch(/ Do\b/); // the artwork
    expect((ops.match(/ re\b/g) ?? []).length).toBeGreaterThan(40); // QR runs + bars
    expect(ops).toMatch(/ Tj\b|TJ\b/); // the ID
    expect(ops).toMatch(/\b2 Tr\b/); // fill and stroke, for weight
    const all = dicts(doc);
    const type0 = all.filter((d) => d.get(PDFName.of("Subtype")) === PDFName.of("Type0"));
    expect(type0).toHaveLength(1);
    // A subset is named ABCDEF+Geist-Regular.
    expect(String(type0[0].get(PDFName.of("BaseFont")))).toMatch(/^\/[A-Z]{6}\+Geist/);
    // Embedded, not just referenced: the descriptor carries the font file.
    const descriptors = all.filter((d) => d.get(PDFName.of("Type")) === PDFName.of("FontDescriptor"));
    expect(descriptors).toHaveLength(1);
    expect(descriptors[0].get(PDFName.of("FontFile2"))).toBeDefined();
    // No unembedded standard font is left anywhere.
    expect(all.some((d) => d.get(PDFName.of("Subtype")) === PDFName.of("Type1"))).toBe(false);
  });

  it("the vector QR and bars, as placed on the page, scan back to the ID", async () => {
    const doc = await PDFDocument.load(await buildBackPdf({ codes: ["M-000123"], staticBackPng: tinyPng(), idFont }));
    const page = doc.getPage(0);
    // Each filled group of `re` rectangles: the QR first, then the bars.
    const groups = contentOf(page)
      .split(/\bf\b/)
      .map((chunk) => [...chunk.matchAll(/(-?[\d.]+) (-?[\d.]+) (-?[\d.]+) (-?[\d.]+) re\b/g)].map((m) => m.slice(1, 5).map(Number)))
      .filter((rects) => rects.length > 0);
    expect(groups).toHaveLength(2);

    const scale = 6; // px per point
    const width = Math.ceil(page.getWidth() * scale);
    const height = Math.ceil(page.getHeight() * scale);
    const raster = (rects: number[][]) => {
      const lum = new Uint8ClampedArray(width * height).fill(255);
      for (const [x, y, w, h] of rects) {
        // PDF y grows upwards; the bitmap's rows grow downwards.
        const top = Math.round((page.getHeight() - y - h) * scale);
        const bottom = Math.round((page.getHeight() - y) * scale);
        for (let row = top; row < bottom; row++)
          lum.fill(0, row * width + Math.round(x * scale), row * width + Math.round((x + w) * scale));
      }
      return new RGBLuminanceSource(lum, width, height);
    };
    const qr = new QRCodeReader().decode(new BinaryBitmap(new HybridBinarizer(raster(groups[0]))));
    expect(qr.getText()).toBe("M-000123");
    const bars = new Code128Reader().decode(new BinaryBitmap(new GlobalHistogramBinarizer(raster(groups[1]))));
    expect(bars.getText()).toBe("M-000123");

    // Not mirrored (a reader would forgive that): the top-right finder is on the page's top row.
    const right = Math.max(...groups[0].map(([x, , w]) => x + w));
    const top = Math.max(...groups[0].map(([, y, , h]) => y + h));
    const bottom = Math.min(...groups[0].map(([, y]) => y));
    const endsRight = ([x, , w]: number[]) => Math.abs(x + w - right) < 0.01;
    expect(groups[0].some((r) => Math.abs(r[1] + r[3] - top) < 0.01 && endsRight(r))).toBe(true);
    expect(groups[0].some((r) => Math.abs(r[1] - bottom) < 0.01 && endsRight(r))).toBe(false);

    // The QR sits in the dark panel's left third; the bars on the cream side.
    const xs = (rects: number[][]) => rects.flatMap(([x, , w]) => [x, x + w]);
    expect(Math.max(...xs(groups[0]))).toBeLessThan(page.getWidth() * 0.4);
    expect(Math.min(...xs(groups[1]))).toBeGreaterThan(page.getWidth() * 0.45);
  });

  it("adds the cut and safe-zone lines only to a proof", async () => {
    const plain = contentOf((await PDFDocument.load(await buildBackPdf({ codes: ["M-000001"], staticBackPng: tinyPng(), idFont }))).getPage(0));
    const proof = contentOf(
      (await PDFDocument.load(await buildBackPdf({ codes: ["M-000001"], staticBackPng: tinyPng(), idFont, proof: true }))).getPage(0),
    );
    expect(plain).not.toMatch(/\bS\b/); // no strokes
    expect((proof.match(/\bS\b/g) ?? []).length).toBe(2);
    expect(proof).toMatch(/\] \d+(\.\d+)? d\b/); // the dashed safe zone
  });

  it("a long prefix still fits under the QR", async () => {
    const doc = await PDFDocument.load(await buildBackPdf({ codes: ["ABC-999999"], staticBackPng: tinyPng(), idFont }));
    const size = Number(/\/\S+ ([\d.]+) Tf/.exec(contentOf(doc.getPage(0)))?.[1]);
    const plain = await PDFDocument.load(await buildBackPdf({ codes: ["M-000001"], staticBackPng: tinyPng(), idFont }));
    expect(size).toBeLessThan(Number(/\/\S+ ([\d.]+) Tf/.exec(contentOf(plain.getPage(0)))?.[1]));
  });

  it("refuses an empty list", async () => {
    await expect(buildBackPdf({ codes: [], staticBackPng: tinyPng(), idFont })).rejects.toThrow();
  });
});

describe("buildFrontPdf and buildCardPdf", () => {
  it("the front is one page of the same size", async () => {
    const doc = await PDFDocument.load(await buildFrontPdf({ staticFrontPng: tinyPng([27, 15, 8]) }));
    expect(doc.getPageCount()).toBe(1);
    expect(doc.getPage(0).getWidth()).toBeCloseTo(PAGE.width, 0);
    expect(imageCount(doc)).toBe(1);
  });

  it("a card file is the front then each back, each artwork embedded once", async () => {
    const doc = await PDFDocument.load(
      await buildCardPdf({
        staticFrontPng: tinyPng([27, 15, 8]),
        staticBackPng: tinyPng(),
        idFont,
        codes: ["M-000001", "M-000002", "M-000003", "M-000004"],
        proof: true,
      }),
    );
    expect(doc.getPageCount()).toBe(5);
    expect(imageCount(doc)).toBe(2);
    expect(contentOf(doc.getPage(0))).not.toMatch(/ re\b/); // the front has no codes
    expect((contentOf(doc.getPage(0)).match(/\bS\b/g) ?? []).length).toBe(2); // but has the guides
  });
});
