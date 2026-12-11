import { readFileSync } from "node:fs";
import { join } from "node:path";
import { PDFDocument, PDFName, PDFRawStream } from "pdf-lib";
import { describe, expect, it } from "vitest";
import { buildBackPdf, buildCardPdf, buildFrontPdf, buildProofPdf } from "@/lib/cards/build-pdf";
import { qrModules } from "@/lib/cards/codes";
import { FRONT_SLOTS, PT_PER_MM, cardToPagePt, qrPlacement } from "@/lib/cards/layout";
import { bounds, contentOf, decodeBars, decodeQr, fillGroups, imageCount } from "../../helpers/pdf-codes";
import { tinyPng } from "../../helpers/png";

const PAGE = { width: 254, height: 164.4 };

/** The ID's font, as the browser fetches it from /fonts. */
const idFont = new Uint8Array(readFileSync(join(process.cwd(), "public/fonts/Geist-Regular.ttf")));
const LOGIN = "https://saqr.example/ar/login";
const LINKS = "https://saqr.example/ar/links";
const back = { staticBackPng: tinyPng([27, 15, 8]), loginUrl: LOGIN, linksUrl: LINKS };
const front = (codes: string[], proof?: boolean) => ({ codes, staticFrontPng: tinyPng([247, 148, 29]), idFont, proof });

type Dict = { get: (n: PDFName) => unknown };
const dicts = (doc: PDFDocument) =>
  doc.context
    .enumerateIndirectObjects()
    .map(([, obj]) => (obj instanceof PDFRawStream ? obj.dict : obj))
    .filter((obj): obj is typeof obj & Dict => "get" in obj && typeof (obj as Dict).get === "function");

const load = async (bytes: Promise<Uint8Array>) => PDFDocument.load(await bytes);
const strokes = (ops: string) => (ops.match(/\bS\b/g) ?? []).length;

describe("buildFrontPdf", () => {
  it("makes one CR80+bleed page per code and embeds the static front once", async () => {
    const doc = await load(buildFrontPdf(front(["M-000001", "M-000002", "M-000003"])));
    expect(doc.getPageCount()).toBe(3);
    for (const page of doc.getPages()) {
      const { width, height } = page.getSize();
      expect(Math.abs(width - PAGE.width)).toBeLessThanOrEqual(0.5);
      expect(Math.abs(height - PAGE.height)).toBeLessThanOrEqual(0.5);
    }
    expect(imageCount(doc)).toBe(1);
  });

  it("draws vector bars and the ID in an embedded subset of Geist, filled and stroked in espresso", async () => {
    const doc = await load(buildFrontPdf(front(["M-000123"])));
    const ops = contentOf(doc.getPage(0));
    expect(ops).toMatch(/ Do\b/); // the artwork
    expect((ops.match(/ re\b/g) ?? []).length).toBeGreaterThan(20); // the bars
    expect(ops).toMatch(/ Tj\b|TJ\b/); // the ID
    expect(ops).toMatch(/\b2 Tr\b/); // fill and stroke, for weight
    expect(ops).toMatch(/0\.10588\d* 0\.05882\d* 0\.03137\d* rg/); // #1B0F08
    const all = dicts(doc);
    const type0 = all.filter((d) => d.get(PDFName.of("Subtype")) === PDFName.of("Type0"));
    expect(type0).toHaveLength(1);
    // A subset is named ABCDEF+Geist-Regular.
    expect(String(type0[0].get(PDFName.of("BaseFont")))).toMatch(/^\/[A-Z]{6}\+Geist/);
    const descriptors = all.filter((d) => d.get(PDFName.of("Type")) === PDFName.of("FontDescriptor"));
    expect(descriptors).toHaveLength(1);
    expect(descriptors[0].get(PDFName.of("FontFile2"))).toBeDefined();
    expect(all.some((d) => d.get(PDFName.of("Subtype")) === PDFName.of("Type1"))).toBe(false);
  });

  it.each(["M-000123", "ABC-999999"])(
    "the bars of %s scan back to the ID, on the strip's left, ten clear modules before the ID",
    async (code) => {
      const doc = await load(buildFrontPdf(front([code])));
      const page = doc.getPage(0);
      const [bars] = fillGroups(page);
      expect(decodeBars(page, bars)).toBe(code);

      const { strip, barcode, id } = FRONT_SLOTS;
      const box = bounds(bars);
      const left = cardToPagePt(barcode.x, 0).x;
      expect(box.left).toBeCloseTo(left, 3);
      // Centred on the strip, inside it.
      const stripTop = cardToPagePt(0, strip.y).y;
      const stripBottom = cardToPagePt(0, strip.y + strip.height).y;
      expect((box.top + box.bottom) / 2).toBeCloseTo((stripTop + stripBottom) / 2, 3);

      // The ID starts at least ten modules after the last bar and ends at its slot.
      const tm = /1 0 0 1 ([\d.]+) ([\d.]+) Tm/.exec(contentOf(page));
      expect(tm).not.toBeNull();
      const idLeft = Number(tm![1]);
      expect(idLeft - box.right).toBeGreaterThanOrEqual(10 * barcode.module * PT_PER_MM - 1e-6);
      expect(Number(tm![2])).toBeCloseTo(cardToPagePt(0, id.baseline).y, 3);
    },
  );

  it("refuses an empty list", async () => {
    await expect(buildFrontPdf(front([]))).rejects.toThrow();
  });
});

describe("buildBackPdf", () => {
  it("is one page: the static back with the sign-in QR, then the links QR", async () => {
    const doc = await load(buildBackPdf(back));
    expect(doc.getPageCount()).toBe(1);
    expect(imageCount(doc)).toBe(1);
    const page = doc.getPage(0);
    const groups = fillGroups(page);
    expect(groups.map((g) => decodeQr(page, g))).toEqual([LOGIN, LINKS]);
    // Sign-in on the left, links to its right, both left of the wordmark's column.
    const [login, links] = groups.map(bounds);
    expect(login.right).toBeLessThan(links.left);
    expect(links.right).toBeLessThan(page.getWidth() * 0.9);

    // Not mirrored or turned (a reader would forgive that): the drawn modules are the QR's own grid.
    const modules = qrModules(LOGIN);
    const place = qrPlacement(0, modules.length);
    const [left, top] = [cardToPagePt(place.x, 0).x, cardToPagePt(0, place.y).y];
    const m = place.module * PT_PER_MM;
    const drawn = modules.map((row) => row.map(() => false));
    for (const [x, y, w, h] of groups[0]) {
      const row = Math.round((top - (y + h)) / m);
      for (let col = Math.round((x - left) / m); col < Math.round((x + w - left) / m); col++) drawn[row][col] = true;
    }
    expect(drawn).toEqual(modules);
  });

  it("a long site address still fits, as a bigger QR version with smaller modules", async () => {
    const origin = `https://${"a".repeat(60)}.example`;
    const doc = await load(buildBackPdf({ ...back, loginUrl: `${origin}/ar/login`, linksUrl: `${origin}/ar/links` }));
    const page = doc.getPage(0);
    expect(fillGroups(page).map((g) => decodeQr(page, g))).toEqual([`${origin}/ar/login`, `${origin}/ar/links`]);
  });
});

describe("guides, the proof and a single card", () => {
  it("adds the cut and safe-zone lines only to a proof", async () => {
    const plain = contentOf((await load(buildFrontPdf(front(["M-000001"])))).getPage(0));
    const proof = contentOf((await load(buildFrontPdf(front(["M-000001"], true)))).getPage(0));
    expect(strokes(plain)).toBe(0);
    expect(strokes(proof)).toBe(2);
    expect(proof).toMatch(/\] \d+(\.\d+)? d\b/); // the dashed safe zone
    expect(strokes(contentOf((await load(buildBackPdf({ ...back, proof: true }))).getPage(0)))).toBe(2);
  });

  it("a proof is the back, then each front, every page with guides, each artwork embedded once", async () => {
    const doc = await load(buildProofPdf({ ...back, ...front(["M-000001", "M-000002", "M-000003", "M-000004"]) }));
    expect(doc.getPageCount()).toBe(5);
    expect(imageCount(doc)).toBe(2);
    const pages = doc.getPages().map(contentOf);
    expect(pages[0]).not.toMatch(/ Tj\b|TJ\b/); // the back: no ID
    expect(fillGroups(doc.getPage(0))).toHaveLength(2); // its two QRs
    for (const ops of pages.slice(1)) expect(ops).toMatch(/ Tj\b|TJ\b/);
    for (const ops of pages) expect(strokes(ops)).toBe(2);
  });

  it("a card file is the front, then the back, with no guides", async () => {
    const doc = await load(buildCardPdf({ ...back, ...front(["M-000123"]) }));
    expect(doc.getPageCount()).toBe(2);
    expect(imageCount(doc)).toBe(2);
    expect(decodeBars(doc.getPage(0), fillGroups(doc.getPage(0))[0])).toBe("M-000123");
    expect(fillGroups(doc.getPage(1)).map((g) => decodeQr(doc.getPage(1), g))).toEqual([LOGIN, LINKS]);
    for (const page of doc.getPages()) expect(strokes(contentOf(page))).toBe(0);
  });
});
