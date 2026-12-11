import { CARD_FONT_FAMILY, type CardAssets, type TextMeasure } from "./artwork";

/**
 * Browser only: turns the card's SVG artwork into PNGs, and loads what the SVG must carry
 * inline, plus the PDF's ID font. An SVG drawn to a canvas is an isolated image: it can't
 * load files or see the page's fonts, so the brand files and the page's own Cairo are
 * inlined as data: URLs. The same Cairo files measure the text the artwork lays out.
 */

const ASSETS = {
  emblem: "/brand/card/saqr-emblem.svg",
  emblemMono: "/brand/card/saqr-emblem-mono-white.svg",
  wordmarkOnOrange: "/brand/card/saqr-wordmark-nobranch-on-orange.svg",
  wordmarkDark: "/brand/card/saqr-wordmark-nobranch-dark.svg",
} as const;
const ID_FONT = "/fonts/Geist-Regular.ttf";

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

async function fetchDataUrl(url: string): Promise<string> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`could not load ${url}`);
  return blobToDataUrl(await res.blob());
}

const unquote = (v: string) => v.trim().replace(/^["']|["']$/g, "");

function weightsOf(value: string): number[] {
  return value
    .split(/\s+/)
    .map((w) => (w === "normal" ? 400 : w === "bold" ? 700 : Number(w)))
    .filter((w) => Number.isFinite(w));
}

/** Every `@font-face` rule in the page's stylesheets, nested ones included; another origin's sheet is skipped. */
function fontFaceRules(): { rule: CSSFontFaceRule; base: string }[] {
  const out: { rule: CSSFontFaceRule; base: string }[] = [];
  const walk = (rules: CSSRuleList, base: string) => {
    for (const rule of Array.from(rules)) {
      if (rule instanceof CSSFontFaceRule) out.push({ rule, base });
      else if ("cssRules" in rule) walk((rule as CSSGroupingRule).cssRules, base);
    }
  };
  for (const sheet of Array.from(document.styleSheets)) {
    try {
      walk(sheet.cssRules, sheet.href ?? document.baseURI);
    } catch {
      // A cross-origin sheet can't be read; it holds none of our fonts.
    }
  }
  return out;
}

/**
 * Whether a CSS `unicode-range` covers a code point (`U+600-6FF`, `U+6??`, `U+0-FF`, …).
 * An empty range covers everything, as in CSS.
 */
export function coversCodePoint(range: string, cp: number): boolean {
  if (!range.trim()) return true;
  return range.split(",").some((token) => {
    const m = /^\s*U\+([0-9A-F?]+)(?:-([0-9A-F]+))?\s*$/i.exec(token);
    if (!m) return false;
    const low = parseInt(m[1].replace(/\?/g, "0"), 16);
    const high = parseInt(m[2] ?? m[1].replace(/\?/g, "F"), 16);
    return cp >= low && cp <= high;
  });
}

/** Characters the card can't do without: an Arabic letter (kaf) and a digit. */
const MUST_COVER = [0x0643, 0x0030];

/** One of Cairo's files, inlined, with the weights and the range the page declares it for. */
type CairoFile = { data: string; weight: string; range: string; style: string };

/**
 * The page's Cairo (loaded by `next/font` as `--font-cairo`), its files inlined as data:
 * URLs. Each file is one variable font, so it is declared once with the span of weights the
 * page uses it for.
 *
 * Throws when Cairo can't be found, fetched or read, or doesn't cover Arabic and digits:
 * a card must never be printed in whatever fallback face the admin's computer has. Each
 * file is also loaded as a `FontFace` here, which proves it parses before any render.
 */
async function inlineCairo(): Promise<CairoFile[]> {
  const family = unquote(getComputedStyle(document.documentElement).getPropertyValue("--font-cairo").split(",")[0] ?? "");
  if (!family) throw new Error("the page has no Cairo");
  const files = new Map<string, { weights: number[]; range: string; style: string }>();
  for (const { rule, base } of fontFaceRules()) {
    if (unquote(rule.style.getPropertyValue("font-family")) !== family) continue;
    const src = /url\(\s*["']?([^"')]+)["']?\s*\)/.exec(rule.style.getPropertyValue("src"))?.[1];
    if (!src) continue;
    const url = new URL(src, base).href;
    const file = files.get(url) ?? {
      weights: [],
      range: rule.style.getPropertyValue("unicode-range"),
      style: rule.style.getPropertyValue("font-style") || "normal",
    };
    file.weights.push(...weightsOf(rule.style.getPropertyValue("font-weight") || "400"));
    files.set(url, file);
  }
  const ranges = [...files.values()].map((f) => f.range);
  if (!MUST_COVER.every((cp) => ranges.some((range) => coversCodePoint(range, cp)))) {
    throw new Error("Cairo's files don't cover the card's text");
  }
  return Promise.all(
    [...files].map(async ([url, { weights, range, style }]) => {
      const data = await fetchDataUrl(url);
      await new FontFace(`${CARD_FONT_FAMILY}-check`, `url(${data})`).load();
      const min = Math.min(...weights);
      const max = Math.max(...weights);
      return { data, weight: min === max ? `${min}` : `${min} ${max}`, range, style };
    }),
  );
}

/** The inlined Cairo as `@font-face` rules under `CARD_FONT_FAMILY`, for the SVG artwork. */
const fontCssOf = (files: CairoFile[]) =>
  files
    .map(
      ({ data, weight, range, style }) =>
        `@font-face{font-family:${CARD_FONT_FAMILY};font-style:${style};font-weight:${weight};` +
        `src:url(${data});${range ? `unicode-range:${range};` : ""}}`,
    )
    .join("");

/** The faces the measure uses, so a later render replaces rather than piles them up. */
let measureFaces: FontFace[] = [];

/**
 * The artwork's text measure: the same Cairo files, added to the page's fonts under
 * `CARD_FONT_FAMILY` and loaded, measured on a canvas at 100 px and scaled, so a pill fits
 * its label and an icon sits beside its line as the rendered SVG will set them.
 */
async function cardTextMeasure(files: CairoFile[]): Promise<TextMeasure> {
  const faces = files.map(
    ({ data, weight, range, style }) =>
      new FontFace(CARD_FONT_FAMILY, `url(${data})`, { weight, style, ...(range ? { unicodeRange: range } : {}) }),
  );
  await Promise.all(faces.map((face) => face.load()));
  for (const face of measureFaces) document.fonts.delete(face);
  for (const face of faces) document.fonts.add(face);
  measureFaces = faces;
  const ctx = document.createElement("canvas").getContext("2d");
  if (!ctx) throw new Error("no 2D canvas");
  return (text, size, weight) => {
    ctx.font = `${weight} 100px ${CARD_FONT_FAMILY}`;
    return (ctx.measureText(text).width * size) / 100;
  };
}

/** The brand files, the font and its measure, inline, for `frontStaticSvg` and `backStaticSvg`. */
export async function loadCardAssets(): Promise<CardAssets> {
  const [emblem, emblemMono, wordmarkOnOrange, wordmarkDark, cairo] = await Promise.all([
    fetchDataUrl(ASSETS.emblem),
    fetchDataUrl(ASSETS.emblemMono),
    fetchDataUrl(ASSETS.wordmarkOnOrange),
    fetchDataUrl(ASSETS.wordmarkDark),
    inlineCairo(),
  ]);
  return { emblem, emblemMono, wordmarkOnOrange, wordmarkDark, fontCss: fontCssOf(cairo), measure: await cardTextMeasure(cairo) };
}

/** The ID's font file (Geist, OFL), embedded into each PDF as a subset. */
export async function loadIdFont(): Promise<Uint8Array> {
  const res = await fetch(ID_FONT);
  if (!res.ok) throw new Error(`could not load ${ID_FONT}`);
  return new Uint8Array(await res.arrayBuffer());
}

/** A timer, not an animation frame: frames stop while the tab is in the background. */
const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** Some of the canvas still transparent: a few points across it, corners and middle. */
function hasGaps(ctx: CanvasRenderingContext2D, w: number, h: number): boolean {
  const points = [0.02, 0.5, 0.98].flatMap((fx) => [0.02, 0.5, 0.98].map((fy) => [fx * w, fy * h]));
  return points.some(([x, y]) => ctx.getImageData(Math.floor(x), Math.floor(y), 1, 1).data[3] < 255);
}

/** A 32-bit FNV-1a hash of every pixel, to tell whether two draws came out the same. */
export function pixelHash(pixels: Uint8ClampedArray): number {
  const words = new Uint32Array(pixels.buffer, pixels.byteOffset, pixels.byteLength >> 2);
  let hash = 0x811c9dc5;
  for (let i = 0; i < words.length; i++) hash = Math.imul(hash ^ words[i], 0x01000193);
  return hash >>> 0;
}

/** Draws between two stability checks, and how many draws before giving up. */
const SETTLE_MS = 150;
const MAX_DRAWS = 10;

/**
 * The SVG drawn to a canvas `widthPx` wide (the height follows its viewBox), as PNG bytes.
 * The SVG's own size is set to the raster's first, so it is drawn sharp, not scaled up.
 *
 * An SVG image can paint before everything inside it has: a missing emblem, text still in
 * its font's invisible loading period, or nothing at all (seen once, on a cold render). So
 * it is drawn until two draws 150 ms apart give identical pixels and the page is fully
 * opaque (the artwork covers it all); after 10 draws without that, it throws, and no file
 * is built from a half-painted side.
 */
export async function renderArtworkPng(svg: string, widthPx: number): Promise<Uint8Array> {
  const box = /viewBox="0 0 ([\d.]+) ([\d.]+)"/.exec(svg);
  if (!box) throw new Error("the artwork has no viewBox");
  const heightPx = Math.round((widthPx * Number(box[2])) / Number(box[1]));
  const sized = svg.replace(/^<svg([^>]*?) width="[^"]*" height="[^"]*"/, `<svg$1 width="${widthPx}" height="${heightPx}"`);
  const url = URL.createObjectURL(new Blob([sized], { type: "image/svg+xml" }));
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    const canvas = document.createElement("canvas");
    canvas.width = widthPx;
    canvas.height = heightPx;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) throw new Error("no 2D canvas");
    let previous: number | null = null;
    for (let draw = 1; ; draw++) {
      ctx.clearRect(0, 0, widthPx, heightPx);
      ctx.drawImage(img, 0, 0, widthPx, heightPx);
      const hash = hasGaps(ctx, widthPx, heightPx) ? null : pixelHash(ctx.getImageData(0, 0, widthPx, heightPx).data);
      if (hash !== null && hash === previous) break;
      if (draw === MAX_DRAWS) throw new Error("the artwork did not settle");
      previous = hash;
      await wait(SETTLE_MS);
    }
    const png = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
    if (!png) throw new Error("the canvas gave no PNG");
    return new Uint8Array(await png.arrayBuffer());
  } finally {
    URL.revokeObjectURL(url);
  }
}
