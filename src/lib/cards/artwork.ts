import { interpolate, isolate } from "@/i18n/interpolate";
import { BACK_SLOTS, CARD_MM, FRONT_SLOTS, MOCKUP_PX_PER_MM, PAGE_MM } from "./layout";

/**
 * The card's static artwork as SVG strings: the front, and the back's layer under the codes
 * (design A, back A2). Pure; the browser rasterises them (`renderArtworkPng`), so it shapes
 * all the Arabic text. Only the Latin ID and the codes are drawn later, by the PDF builder.
 *
 * Units are the mockup's: 5 per mm, so a page with its bleed is 448 × 290 and the card itself
 * sits at (10, 10). An SVG drawn to a canvas can load nothing, so every image and font
 * arrives inline as a data: URL (`CardAssets`).
 */

/** The card's lines, from the Arabic dictionary's `cardArtwork`: cards are Arabic whatever the UI language. */
export type CardArtworkText = {
  studentCard: string;
  branch: string;
  pointCamera: string;
  personal: string;
  ifFound: string;
};

/** data: URLs for the images, and `@font-face` rules (data: URLs too) for `CARD_FONT_FAMILY`; may be empty. */
export type CardAssets = { emblem: string; wordmarkDark: string; wordmarkLight: string; fontCss: string };

/** The family the inlined Cairo is declared under; system Arabic faces follow if it's missing. */
export const CARD_FONT_FAMILY = "CardCairo";
const FONT_STACK = `${CARD_FONT_FAMILY},Cairo,"Segoe UI",Tahoma,"Noto Sans Arabic","Geeza Pro",Arial,sans-serif`;

/** The brand files' proportions (height / width). */
const EMBLEM_RATIO = 671 / 953;
const WORDMARK_RATIO = 240 / 1422;

const U = MOCKUP_PX_PER_MM;
const PAGE_W = PAGE_MM.width * U;
const PAGE_H = PAGE_MM.height * U;
const BLEED = CARD_MM.bleed * U;
const CARD_W = CARD_MM.width * U;
const CARD_H = CARD_MM.height * U;
/** Cairo's ascent, for a mockup span's baseline: top + 1.303 em. */
const ASCENT = 1.303;

/** A length in mm as SVG units, without float noise. */
const s = (mm: number) => Math.round(mm * U * 1000) / 1000;
const num = (v: number) => Math.round(v * 1000) / 1000;

const LRI = String.fromCharCode(0x2066);
const PDI = String.fromCharCode(0x2069);
const EN_SPACE = String.fromCharCode(0x2002);
const BULLET = String.fromCharCode(0x2022);
const MIDDLE_DOT = String.fromCharCode(0x00b7);

const ENTITIES: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
/** Text or an attribute value, escaped for XML. */
const esc = (text: string) => text.replace(/[&<>"']/g, (c) => ENTITIES[c]);

/** An Egyptian mobile as `010 1234 5678`; any other number as it is. */
export function cardPhone(digits: string): string {
  return /^01\d{9}$/.test(digits) ? `${digits.slice(0, 3)} ${digits.slice(3, 7)} ${digits.slice(7)}` : digits;
}

/** «فرع <branch>», the branch isolated so a Latin name can't reorder the line. */
const branchLine = (text: CardArtworkText, branchName: string) =>
  interpolate(text.branch, { branch: isolate(branchName) });

function svgDocument(defs: string, fontCss: string, body: string): string {
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${num(PAGE_W)}" height="${num(PAGE_H)}" viewBox="0 0 ${num(PAGE_W)} ${num(PAGE_H)}">` +
    `<defs><style><![CDATA[${fontCss}text{font-family:${FONT_STACK}}]]></style>${defs}</defs>` +
    `<g transform="translate(${num(BLEED)} ${num(BLEED)})">${body}</g></svg>`
  );
}

/** CSS `radial-gradient(rx ry at cx cy, …)` as an SVG gradient in card units. */
function radial(id: string, cx: number, cy: number, rx: number, ry: number, stops: string): string {
  return (
    `<radialGradient id="${id}" gradientUnits="userSpaceOnUse" cx="0" cy="0" r="1" ` +
    `gradientTransform="translate(${num(cx)} ${num(cy)}) scale(${num(rx)} ${num(ry)})">${stops}</radialGradient>`
  );
}

/** A full-bleed rectangle (the card plus 2 mm on each side). */
const bleedRect = (fill: string) =>
  `<rect x="${-BLEED}" y="${-BLEED}" width="${num(PAGE_W)}" height="${num(PAGE_H)}" fill="${fill}"/>`;

/** The front's faint maths and science glyphs: [left, top, size, text], from the mockup. */
const GLYPHS: [number, number, number, string][] = [
  [22, 14, 15, "E=mc²"],
  [118, 58, 13, "sin θ"],
  [40, 200, 14, "y=mx+b"],
  [20, 118, 22, "∑"],
  [150, 156, 18, "π"],
  [210, 22, 16, "NaCl"],
  [190, 228, 17, "Ω"],
  [76, 96, 20, String.fromCharCode(0x0628)],
  [96, 176, 16, String.fromCharCode(0x0662)],
  [120, 236, 13, "H₂O"],
  [250, 70, 14, "√x"],
];

/** The front, the same on every card: espresso, an orange glow and spine, the emblem, the name, «كارت الطالب · فرع …». */
export function frontSvg(b: { branchName: string; text: CardArtworkText; assets: CardAssets }): string {
  const { emblem, wordmark, label, spine } = FRONT_SLOTS;
  const emblemW = s(emblem.width);
  const wordmarkW = s(wordmark.width);
  const defs =
    radial(
      "bg",
      CARD_W,
      0,
      1.2 * CARD_W,
      1.2 * CARD_H,
      `<stop offset="0" stop-color="#4A2312"/><stop offset=".55" stop-color="#1B0F08"/><stop offset="1" stop-color="#130A06"/>`,
    ) +
    radial(
      "glow",
      0.78 * CARD_W,
      0.3 * CARD_H,
      0.7 * CARD_W,
      0.9 * CARD_H,
      `<stop offset="0" stop-color="#F7941D" stop-opacity=".28"/><stop offset=".6" stop-color="#F7941D" stop-opacity="0"/>`,
    ) +
    `<linearGradient id="spine" gradientUnits="userSpaceOnUse" x1="0" y1="0" x2="0" y2="${num(CARD_H)}">` +
    `<stop offset="0" stop-color="#FFC04D"/><stop offset=".4" stop-color="#F7941D"/><stop offset="1" stop-color="#E9780E"/></linearGradient>` +
    `<filter id="shadow" x="-25%" y="-25%" width="150%" height="170%">` +
    `<feDropShadow dx="0" dy="6" stdDeviation="7" flood-color="#000000" flood-opacity=".45"/></filter>`;

  const glyphs = GLYPHS.map(
    ([left, top, size, glyph]) =>
      `<text x="${left}" y="${num(top + ASCENT * size)}" font-size="${size}" direction="ltr">${esc(glyph)}</text>`,
  ).join("");

  const body =
    bleedRect("url(#bg)") +
    bleedRect("url(#glow)") +
    `<g fill="#FFC04D" fill-opacity=".09" font-weight="700">${glyphs}</g>` +
    `<rect x="${-BLEED}" y="${-BLEED}" width="${num(BLEED + s(spine.width))}" height="${num(PAGE_H)}" fill="url(#spine)"/>` +
    `<rect x="${s(spine.line.x)}" y="${-BLEED}" width="${s(spine.line.width)}" height="${num(PAGE_H)}" fill="#F7941D" fill-opacity=".55"/>` +
    `<image href="${esc(b.assets.emblem)}" x="${num(CARD_W - s(emblem.right) - emblemW)}" y="${s(emblem.top)}" ` +
    `width="${emblemW}" height="${num(emblemW * EMBLEM_RATIO)}" filter="url(#shadow)"/>` +
    `<image href="${esc(b.assets.wordmarkDark)}" x="${num(CARD_W - s(wordmark.right) - wordmarkW)}" y="${s(wordmark.top)}" ` +
    `width="${wordmarkW}" height="${num(wordmarkW * WORDMARK_RATIO)}"/>` +
    `<text x="${num(CARD_W - s(label.right))}" y="${s(label.baseline)}" font-size="${s(label.size)}" direction="rtl" text-anchor="start">` +
    `<tspan fill="#FFC04D" font-weight="800">${esc(b.text.studentCard)}</tspan>` +
    `<tspan fill="#F7941D" fill-opacity=".7">${EN_SPACE}${BULLET}${EN_SPACE}</tspan>` +
    `<tspan fill="#FFF6EA" fill-opacity=".8" font-weight="600">${esc(branchLine(b.text, b.branchName))}</tspan></text>`;

  return svgDocument(defs, b.assets.fontCss, body);
}

/**
 * The back's static layer (A2): the dark panel with the QR's cream box and white square,
 * «وجّه الكاميرا هنا», and the cream side with the name, «كارت الطالب · فرع …», the
 * barcode's white box and the two closing lines. The QR, the ID and the bars are left out.
 */
export function backStaticSvg(b: {
  branchName: string;
  phone: string;
  text: CardArtworkText;
  assets: CardAssets;
}): string {
  const { panel, qrBox, qr, cameraHint, side, wordmark, branchLine: line, barcodeBox, notes } = BACK_SLOTS;
  const right = s(side.right);
  const wordmarkW = s(wordmark.width);
  const [beforePhone, afterPhone = ""] = b.text.ifFound.split("{phone}");
  const defs = radial(
    "panel",
    0,
    0,
    1.2 * s(panel.width),
    1.2 * CARD_H,
    `<stop offset="0" stop-color="#4A2312"/><stop offset=".7" stop-color="#1B0F08"/>`,
  );
  const rtl = (y: number, size: number, attrs: string, content: string) =>
    `<text x="${right}" y="${s(y)}" font-size="${s(size)}" direction="rtl" text-anchor="start" ${attrs}>${content}</text>`;

  const body =
    bleedRect("#FFF6EA") +
    `<rect x="${-BLEED}" y="${-BLEED}" width="${num(BLEED + s(panel.width))}" height="${num(PAGE_H)}" fill="url(#panel)"/>` +
    `<rect x="${s(panel.width)}" y="${-BLEED}" width="${s(panel.stripe)}" height="${num(PAGE_H)}" fill="#F7941D"/>` +
    `<rect x="${s(qrBox.x)}" y="${s(qrBox.y)}" width="${s(qrBox.size)}" height="${s(qrBox.size)}" rx="${s(qrBox.radius)}" fill="#FFF6EA"/>` +
    `<rect x="${s(qr.x)}" y="${s(qr.y)}" width="${s(qr.size)}" height="${s(qr.size)}" fill="#FFFFFF"/>` +
    `<text x="${s(cameraHint.centerX)}" y="${s(cameraHint.baseline)}" font-size="${s(cameraHint.size)}" direction="rtl" ` +
    `text-anchor="middle" fill="#FFF6EA" fill-opacity=".75">${esc(b.text.pointCamera)}</text>` +
    `<image href="${esc(b.assets.wordmarkLight)}" x="${num(right - wordmarkW)}" y="${s(wordmark.top)}" ` +
    `width="${wordmarkW}" height="${num(wordmarkW * WORDMARK_RATIO)}"/>` +
    rtl(
      line.baseline,
      line.size,
      `font-weight="700" fill="#8E4A22"`,
      esc(`${b.text.studentCard} ${MIDDLE_DOT} ${branchLine(b.text, b.branchName)}`),
    ) +
    `<rect x="${s(barcodeBox.x)}" y="${s(barcodeBox.y)}" width="${s(barcodeBox.width)}" height="${s(barcodeBox.height)}" ` +
    `rx="${s(barcodeBox.radius)}" fill="#FFFFFF"/>` +
    `<g font-weight="600" fill="#4A2312">` +
    rtl(notes.baselines[0], notes.size, "", esc(b.text.personal)) +
    rtl(
      notes.baselines[1],
      notes.size,
      "",
      `${esc(beforePhone)}<tspan font-weight="800">${LRI}${esc(cardPhone(b.phone))}${PDI}</tspan>${esc(afterPhone)}`,
    ) +
    `</g>`;

  return svgDocument(defs, b.assets.fontCss, body);
}
