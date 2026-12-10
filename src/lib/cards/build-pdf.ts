import fontkit from "@pdf-lib/fontkit";
import {
  PDFArray,
  PDFDict,
  PDFDocument,
  PDFName,
  TextRenderingMode,
  appendBezierCurve,
  beginText,
  closePath,
  endText,
  fill,
  lineTo,
  moveTo,
  popGraphicsState,
  pushGraphicsState,
  rectangle,
  setCharacterSpacing,
  setDashPattern,
  setFillingRgbColor,
  setFontAndSize,
  setLineWidth,
  setStrokingRgbColor,
  setTextMatrix,
  setTextRenderingMode,
  showText,
  stroke,
  type PDFFont,
  type PDFImage,
  type PDFOperator,
  type PDFPage,
} from "pdf-lib";
import { barRuns, code128Bars, qrModules, qrRuns } from "./codes";
import { BACK_SLOTS, CARD_MM, PT_PER_MM, SAFE_MM, cardToPagePt, pageSizePt } from "./layout";

/**
 * The print-shop PDFs, assembled with pdf-lib (browser and node). Each page is the card plus
 * its bleed. The artwork arrives as one PNG per side, embedded once per file; on the backs,
 * each card's QR, ID and Code 128 are drawn over it as vectors, so they stay sharp at any
 * print resolution. The ID is set in Geist (OFL, `public/fonts`), embedded as a subset so a
 * print shop's preflight finds every font in the file; it is filled and stroked in the
 * same orange for a bold weight.
 */

type Rgb = [number, number, number];
const hex = (h: string): Rgb => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16) / 255) as Rgb;

/** The mockup's code colour (espresso) and the ID's orange. */
const INK = hex("#1B0F08");
const ID_ORANGE = hex("#FFC04D");
/** Proof guides: the cut in magenta, the safe zone dashed in cyan (never printed on real cards). */
const CUT_COLOR = hex("#E6007E");
const SAFE_COLOR = hex("#00A3E0");

const mm = (v: number) => v * PT_PER_MM;

/** The ID's outline, in points: with the fill, it reads as bold. */
const ID_STROKE_PT = 0.3;

async function newDocument(): Promise<PDFDocument> {
  const doc = await PDFDocument.create();
  doc.setCreator("Saqr");
  doc.setProducer("Saqr");
  doc.registerFontkit(fontkit);
  return doc;
}

function addArtworkPage(doc: PDFDocument, art: PDFImage): PDFPage {
  const { width, height } = pageSizePt();
  const page = doc.addPage([width, height]);
  page.drawImage(art, { x: 0, y: 0, width, height });
  return page;
}

/** A rounded rectangle on the card (mm from its top-left) as a closed PDF path. */
function roundedRect(x: number, y: number, w: number, h: number, r: number): PDFOperator[] {
  const k = 0.5523 * r; // a circle's quarter as one cubic Bézier
  const ops: PDFOperator[] = [];
  const at = (cx: number, cy: number) => {
    const q = cardToPagePt(cx, cy);
    return [q.x, q.y] as const;
  };
  ops.push(moveTo(...at(x + r, y)));
  ops.push(lineTo(...at(x + w - r, y)));
  ops.push(appendBezierCurve(...at(x + w - r + k, y), ...at(x + w, y + r - k), ...at(x + w, y + r)));
  ops.push(lineTo(...at(x + w, y + h - r)));
  ops.push(appendBezierCurve(...at(x + w, y + h - r + k), ...at(x + w - r + k, y + h), ...at(x + w - r, y + h)));
  ops.push(lineTo(...at(x + r, y + h)));
  ops.push(appendBezierCurve(...at(x + r - k, y + h), ...at(x, y + h - r + k), ...at(x, y + h - r)));
  ops.push(lineTo(...at(x, y + r)));
  ops.push(appendBezierCurve(...at(x, y + r - k), ...at(x + r - k, y), ...at(x + r, y)));
  ops.push(closePath());
  return ops;
}

/** The proof's guides: the rounded cut line, and the safe zone 3 mm inside it. */
function drawGuides(page: PDFPage): void {
  const { width, height, corner } = CARD_MM;
  page.pushOperators(
    pushGraphicsState(),
    setLineWidth(0.5),
    setStrokingRgbColor(...CUT_COLOR),
    ...roundedRect(0, 0, width, height, corner),
    stroke(),
    setLineWidth(0.4),
    setStrokingRgbColor(...SAFE_COLOR),
    setDashPattern([2, 1.5], 0),
    ...roundedRect(SAFE_MM, SAFE_MM, width - 2 * SAFE_MM, height - 2 * SAFE_MM, Math.max(corner - SAFE_MM, 0.5)),
    stroke(),
    popGraphicsState(),
  );
}

/** A filled rectangle on the card (mm from its top-left, y downwards). */
function rect(x: number, y: number, w: number, h: number): PDFOperator {
  const corner = cardToPagePt(x, y + h);
  return rectangle(corner.x, corner.y, mm(w), mm(h));
}

/** The QR as one filled path of row runs, so neighbouring modules never show seams. */
function qrOps(code: string): PDFOperator[] {
  const modules = qrModules(code);
  const { x, y, size } = BACK_SLOTS.qr;
  const m = size / modules.length;
  return [
    setFillingRgbColor(...INK),
    ...qrRuns(modules).map(({ row, col, length }) => rect(x + col * m, y + row * m, length * m, m)),
    fill(),
  ];
}

/** The Code 128, centred in its white box, 10 quiet modules kept clear on each side. */
function barcodeOps(code: string): PDFOperator[] {
  const bars = code128Bars(code);
  const { barcodeBox: box, barcode } = BACK_SLOTS;
  const unit = Math.min(barcode.module, box.width / (bars.length + 2 * barcode.quietModules));
  const left = box.x + (box.width - bars.length * unit) / 2;
  const top = box.y + (box.height - barcode.height) / 2;
  return [
    setFillingRgbColor(...INK),
    ...barRuns(bars).map(({ start, length }) => rect(left + start * unit, top, length * unit, barcode.height)),
    fill(),
  ];
}

/** The ID, centred under the QR with the mockup's letter spacing; a long prefix shrinks to fit (outline included). */
function idOps(page: PDFPage, font: PDFFont, code: string): PDFOperator[] {
  const { centerX, baseline, size, tracking, maxWidth } = BACK_SLOTS.id;
  const gaps = code.length - 1;
  const natural = font.widthOfTextAtSize(code, mm(size)) + mm(tracking) * gaps + ID_STROKE_PT;
  const scale = Math.min(1, (mm(maxWidth) - ID_STROKE_PT) / (natural - ID_STROKE_PT));
  const fontSize = mm(size) * scale;
  const spacing = mm(tracking) * scale;
  const width = font.widthOfTextAtSize(code, fontSize) + spacing * gaps;
  const origin = cardToPagePt(centerX, baseline);
  const key = page.node.newFontDictionary(font.name, font.ref);
  return [
    beginText(),
    setFillingRgbColor(...ID_ORANGE),
    setStrokingRgbColor(...ID_ORANGE),
    setLineWidth(ID_STROKE_PT),
    setTextRenderingMode(TextRenderingMode.FillAndOutline),
    setFontAndSize(key, fontSize),
    setCharacterSpacing(spacing),
    setTextMatrix(1, 0, 0, 1, origin.x - width / 2, origin.y),
    showText(font.encodeText(code)),
    endText(),
  ];
}

function drawBack(page: PDFPage, font: PDFFont, code: string): void {
  page.pushOperators(
    pushGraphicsState(),
    ...qrOps(code),
    ...barcodeOps(code),
    ...idOps(page, font, code),
    popGraphicsState(),
  );
}

type Backs = { codes: string[]; staticBackPng: Uint8Array; idFont: Uint8Array; proof?: boolean };

/** Six capital letters from the text the subset holds, as the PDF spec names a font subset. */
function subsetTag(text: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) hash = Math.imul(hash ^ text.charCodeAt(i), 0x01000193);
  let tag = "";
  for (let i = 0; i < 6; i++) {
    tag += String.fromCharCode(65 + ((hash >>> 0) % 26));
    hash = Math.imul(hash ^ i, 0x01000193);
  }
  return tag;
}

/**
 * Writes the embedded subset out now and names it `ABCDEF+Geist-Regular` (pdf-lib's own
 * `Geist-Regular-2000` lacks the subset tag that preflight checks expect).
 */
async function tagSubset(doc: PDFDocument, font: PDFFont, text: string): Promise<void> {
  await doc.flush();
  const type0 = doc.context.lookup(font.ref, PDFDict);
  const base = type0.lookup(PDFName.of("BaseFont"), PDFName).decodeText().replace(/-\d+$/, "");
  const name = PDFName.of(`${subsetTag(text)}+${base}`);
  type0.set(PDFName.of("BaseFont"), name);
  const cidFont = type0.lookup(PDFName.of("DescendantFonts"), PDFArray).lookup(0, PDFDict);
  cidFont.set(PDFName.of("BaseFont"), name);
  cidFont.lookup(PDFName.of("FontDescriptor"), PDFDict).set(PDFName.of("FontName"), name);
}

async function addBacks(doc: PDFDocument, { codes, staticBackPng, idFont, proof }: Backs): Promise<void> {
  if (codes.length === 0) throw new RangeError("no codes");
  const art = await doc.embedPng(staticBackPng);
  const font = await doc.embedFont(idFont, { subset: true });
  for (const code of codes) {
    const page = addArtworkPage(doc, art);
    drawBack(page, font, code);
    if (proof) drawGuides(page);
  }
  await tagSubset(doc, font, codes.join(","));
}

async function addFront(doc: PDFDocument, png: Uint8Array, proof: boolean): Promise<void> {
  const page = addArtworkPage(doc, await doc.embedPng(png));
  if (proof) drawGuides(page);
}

/** `front.pdf`: the one front every card shares. */
export async function buildFrontPdf(input: { staticFrontPng: Uint8Array; proof?: boolean }): Promise<Uint8Array> {
  const doc = await newDocument();
  await addFront(doc, input.staticFrontPng, input.proof ?? false);
  return doc.save();
}

/** A `back-….pdf` part: one page per code, in order, the static back and the font embedded once. */
export async function buildBackPdf(input: Backs): Promise<Uint8Array> {
  const doc = await newDocument();
  await addBacks(doc, input);
  return doc.save();
}

/** The front, then a back per code: `proof.pdf` (with guides) and a single card's reprint. */
export async function buildCardPdf(input: Backs & { staticFrontPng: Uint8Array }): Promise<Uint8Array> {
  const doc = await newDocument();
  await addFront(doc, input.staticFrontPng, input.proof ?? false);
  await addBacks(doc, input);
  return doc.save();
}
