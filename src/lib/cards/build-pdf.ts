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
import { CARD_MM, FRONT_SLOTS, PT_PER_MM, SAFE_MM, cardToPagePt, pageSizePt, qrPlacement } from "./layout";

/**
 * The print-shop PDFs, assembled with pdf-lib (browser and node). Each page is the card plus
 * its bleed. The artwork arrives as one PNG per side, embedded once per file. On each front,
 * the card's Code 128 and ID are drawn over it as vectors; on the back (one per branch), the
 * sign-in and links QRs. So every code stays sharp at any print resolution. The ID is set in
 * Geist (OFL, `public/fonts`), embedded as a subset so a print shop's preflight finds every
 * font in the file; it is filled and stroked in espresso for a heavier weight.
 */

type Rgb = [number, number, number];
const hex = (h: string): Rgb => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16) / 255) as Rgb;

/** The mockup's ink (espresso), for the bars, the ID and the QRs. */
const INK = hex("#1B0F08");
/** Proof guides: the cut in magenta, the safe zone dashed in cyan (never printed on real cards). */
const CUT_COLOR = hex("#E6007E");
const SAFE_COLOR = hex("#00A3E0");

const mm = (v: number) => v * PT_PER_MM;

/** The ID's outline, in points: with the fill, Geist Regular reads close to the mockup's extra-bold. */
const ID_STROKE_PT = 0.5;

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

/** A QR in plate `i` as one filled path of row runs, so neighbouring modules never show seams. */
function qrOps(i: 0 | 1, text: string): PDFOperator[] {
  const modules = qrModules(text);
  const { x, y, module: m } = qrPlacement(i, modules.length);
  return [
    setFillingRgbColor(...INK),
    ...qrRuns(modules).map(({ row, col, length }) => rect(x + col * m, y + row * m, length * m, m)),
    fill(),
  ];
}

/** The Code 128 on the strip's left, vertically centred; returns where its last bar ends (mm). */
function barcodeOps(code: string): { ops: PDFOperator[]; right: number } {
  const bars = code128Bars(code);
  const { x, centerY, height, module: unit } = FRONT_SLOTS.barcode;
  const top = centerY - height / 2;
  return {
    ops: [
      setFillingRgbColor(...INK),
      ...barRuns(bars).map(({ start, length }) => rect(x + start * unit, top, length * unit, height)),
      fill(),
    ],
    right: x + bars.length * unit,
  };
}

/**
 * The ID, right-aligned in the strip with the mockup's letter spacing. It keeps the bars'
 * quiet zone clear: a long one shrinks (outline included) to start ten modules after them.
 */
function idOps(page: PDFPage, font: PDFFont, code: string, barsRight: number): PDFOperator[] {
  const { right, baseline, size, tracking } = FRONT_SLOTS.id;
  const { centerY, module, quietModules } = FRONT_SLOTS.barcode;
  const gaps = code.length - 1;
  const natural = font.widthOfTextAtSize(code, mm(size)) + mm(tracking) * gaps + ID_STROKE_PT;
  const room = mm(right - barsRight - quietModules * module);
  const scale = Math.min(1, (room - ID_STROKE_PT) / (natural - ID_STROKE_PT));
  const fontSize = mm(size) * scale;
  const spacing = mm(tracking) * scale;
  const width = font.widthOfTextAtSize(code, fontSize) + spacing * gaps;
  // Shrunk, it stays centred on the strip.
  const origin = cardToPagePt(right, centerY + (baseline - centerY) * scale);
  const key = page.node.newFontDictionary(font.name, font.ref);
  return [
    beginText(),
    setFillingRgbColor(...INK),
    setStrokingRgbColor(...INK),
    setLineWidth(ID_STROKE_PT),
    setTextRenderingMode(TextRenderingMode.FillAndOutline),
    setFontAndSize(key, fontSize),
    setCharacterSpacing(spacing),
    setTextMatrix(1, 0, 0, 1, origin.x - width, origin.y),
    showText(font.encodeText(code)),
    endText(),
  ];
}

function drawFront(page: PDFPage, font: PDFFont, code: string): void {
  const bars = barcodeOps(code);
  page.pushOperators(pushGraphicsState(), ...bars.ops, ...idOps(page, font, code, bars.right), popGraphicsState());
}

/** Each card's front: its ID's bars and text over the branch's static front. */
type Fronts = { codes: string[]; staticFrontPng: Uint8Array; idFont: Uint8Array; proof?: boolean };
/** The branch's back: the static back and the two QRs' URLs. */
type Back = { staticBackPng: Uint8Array; loginUrl: string; linksUrl: string; proof?: boolean };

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

async function addFronts(doc: PDFDocument, { codes, staticFrontPng, idFont, proof }: Fronts): Promise<void> {
  if (codes.length === 0) throw new RangeError("no codes");
  const art = await doc.embedPng(staticFrontPng);
  const font = await doc.embedFont(idFont, { subset: true });
  for (const code of codes) {
    const page = addArtworkPage(doc, art);
    drawFront(page, font, code);
    if (proof) drawGuides(page);
  }
  await tagSubset(doc, font, codes.join(","));
}

async function addBack(doc: PDFDocument, { staticBackPng, loginUrl, linksUrl, proof }: Back): Promise<void> {
  const page = addArtworkPage(doc, await doc.embedPng(staticBackPng));
  page.pushOperators(pushGraphicsState(), ...qrOps(0, loginUrl), ...qrOps(1, linksUrl), popGraphicsState());
  if (proof) drawGuides(page);
}

/** A `front-….pdf` part: one page per code, in order, the static front and the font embedded once. */
export async function buildFrontPdf(input: Fronts): Promise<Uint8Array> {
  const doc = await newDocument();
  await addFronts(doc, input);
  return doc.save();
}

/** `back.pdf`: the one back every card of the branch shares. */
export async function buildBackPdf(input: Back): Promise<Uint8Array> {
  const doc = await newDocument();
  await addBack(doc, input);
  return doc.save();
}

/** `proof.pdf`: the back, then a front per code, every page with the cut and safe-zone guides. */
export async function buildProofPdf(input: Fronts & Back): Promise<Uint8Array> {
  const doc = await newDocument();
  await addBack(doc, { ...input, proof: true });
  await addFronts(doc, { ...input, proof: true });
  return doc.save();
}

/** A single card's reprint: its front, then the back. */
export async function buildCardPdf(input: Fronts & Back): Promise<Uint8Array> {
  const doc = await newDocument();
  await addFronts(doc, input);
  await addBack(doc, input);
  return doc.save();
}
