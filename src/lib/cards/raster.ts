import { CARD_FONT_FAMILY, type CardAssets } from "./artwork";

/**
 * Browser only: turns the card's SVG artwork into PNGs, and gathers what the SVG must carry
 * inline. An SVG drawn to a canvas is an isolated image: it can't load files or see the
 * page's fonts, so the brand files and the page's own Cairo are inlined as data: URLs.
 */

const ASSETS = {
  emblem: "/brand/saqr-emblem.svg",
  wordmarkDark: "/brand/card/saqr-wordmark-nobranch-dark.svg",
  wordmarkLight: "/brand/card/saqr-wordmark-nobranch-light.svg",
} as const;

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
 * The page's Cairo (loaded by `next/font` as `--font-cairo`) as `@font-face` rules with the
 * files inlined, under `CARD_FONT_FAMILY`. Each file is one variable font, so it is declared
 * once with the span of weights the page uses it for. Empty when Cairo can't be found or
 * read: the artwork then falls back to the system's Arabic face.
 */
export async function inlineCairoCss(): Promise<string> {
  const family = unquote(getComputedStyle(document.documentElement).getPropertyValue("--font-cairo").split(",")[0] ?? "");
  if (!family) return "";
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
  try {
    const faces = await Promise.all(
      [...files].map(async ([url, { weights, range, style }]) => {
        const min = Math.min(...weights);
        const max = Math.max(...weights);
        const weight = min === max ? `${min}` : `${min} ${max}`;
        return (
          `@font-face{font-family:${CARD_FONT_FAMILY};font-style:${style};font-weight:${weight};` +
          `src:url(${await fetchDataUrl(url)});${range ? `unicode-range:${range};` : ""}}`
        );
      }),
    );
    return faces.join("");
  } catch {
    return "";
  }
}

/** The brand files and the font, inline, for `frontSvg` and `backStaticSvg`. */
export async function loadCardAssets(): Promise<CardAssets> {
  const [emblem, wordmarkDark, wordmarkLight, fontCss] = await Promise.all([
    fetchDataUrl(ASSETS.emblem),
    fetchDataUrl(ASSETS.wordmarkDark),
    fetchDataUrl(ASSETS.wordmarkLight),
    inlineCairoCss(),
  ]);
  return { emblem, wordmarkDark, wordmarkLight, fontCss };
}

/** A timer, not an animation frame: frames stop while the tab is in the background. */
const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** Some of the canvas still transparent: a few points across it, corners and middle. */
function hasGaps(ctx: CanvasRenderingContext2D, w: number, h: number): boolean {
  const points = [0.02, 0.5, 0.98].flatMap((fx) => [0.02, 0.5, 0.98].map((fy) => [fx * w, fy * h]));
  return points.some(([x, y]) => ctx.getImageData(Math.floor(x), Math.floor(y), 1, 1).data[3] < 255);
}

/**
 * The SVG drawn to a canvas `widthPx` wide (the height follows its viewBox), as PNG bytes.
 * The SVG's own size is set to the raster's first, so it is drawn sharp, not scaled up.
 *
 * The card artwork covers its whole page, so a transparent pixel means the browser drew the
 * image before it had painted it (seen once, on a first, cold render): it is drawn again after
 * a pause, and a file is never built from a blank side.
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
    // Inline fonts can settle a moment after the image decodes.
    await wait(50);
    for (let attempt = 0; ; attempt++) {
      ctx.clearRect(0, 0, widthPx, heightPx);
      ctx.drawImage(img, 0, 0, widthPx, heightPx);
      if (!hasGaps(ctx, widthPx, heightPx)) break;
      if (attempt === 10) throw new Error("the artwork did not paint");
      await wait(150);
    }
    const png = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
    if (!png) throw new Error("the canvas gave no PNG");
    return new Uint8Array(await png.arrayBuffer());
  } finally {
    URL.revokeObjectURL(url);
  }
}
