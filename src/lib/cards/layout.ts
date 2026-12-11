import { formatStudentCode } from "@/lib/student-code";

/**
 * The student card's geometry. Pure, so the PDF builder, the artwork and the tests share it.
 *
 * Sizes are in millimetres from the card's top-left corner (the cut line, not the bleed).
 * The approved mockup ("Orange block", `card-final.html`) is drawn at 5 px per mm, so values
 * below are written as `px(…)` with the mockup's own numbers, which keeps them easy to compare.
 */

/** CR80: 85.6 × 54 mm, 3.18 mm corners; 2 mm of bleed on every side. */
export const CARD_MM = { width: 85.6, height: 54, bleed: 2, corner: 3.18 } as const;

/** Nothing important closer than this to the cut (the proof's dashed line). */
export const SAFE_MM = 3;

/** The page: the card plus its bleed, 89.6 × 58 mm. */
export const PAGE_MM = {
  width: CARD_MM.width + 2 * CARD_MM.bleed,
  height: CARD_MM.height + 2 * CARD_MM.bleed,
} as const;

export const PT_PER_MM = 72 / 25.4;

/** The artwork's raster resolution. */
export const RASTER_DPI = 600;

/** Mockup pixels per millimetre. */
export const MOCKUP_PX_PER_MM = 5;

/** A mockup length (px at 5×) in millimetres. */
export const px = (v: number): number => v / MOCKUP_PX_PER_MM;

/** The PDF page, in points. */
export function pageSizePt(): { width: number; height: number } {
  return { width: PAGE_MM.width * PT_PER_MM, height: PAGE_MM.height * PT_PER_MM };
}

/** The artwork raster for a whole page (bleed included): 2117 × 1370 px at 600 dpi. */
export function rasterSizePx(): { width: number; height: number } {
  const perMm = RASTER_DPI / 25.4;
  return { width: Math.round(PAGE_MM.width * perMm), height: Math.round(PAGE_MM.height * perMm) };
}

/** A point on the card (mm from its top-left) in PDF page points (origin bottom-left, bleed included). */
export function cardToPagePt(xMm: number, yMm: number): { x: number; y: number } {
  return {
    x: (xMm + CARD_MM.bleed) * PT_PER_MM,
    y: (PAGE_MM.height - (yMm + CARD_MM.bleed)) * PT_PER_MM,
  };
}

/*
 * "Orange block" (card-final.html, front B with the black slogan, and the back). Text baselines
 * are where the mockup's own lines put them: its Arabic is Alexandria (ascent 0.968 em,
 * descent 0.251 em), so a line box of `normal` height starts 0.968 em above its baseline.
 * The card draws the same baselines in its own fonts.
 */

/**
 * The front, one per card. The artwork (`frontStaticSvg`) draws everything but the Code 128
 * and the ID, which the PDF draws as vectors in the white strip.
 */
export const FRONT_SLOTS = {
  /** The white mono falcon, faint, half off the top-left corner. */
  watermark: { x: px(-120), y: px(-70), width: px(360), opacity: 0.16 },
  /** The full-colour emblem, top left, with its soft drop shadow. */
  emblem: { x: px(18), y: px(6), width: px(150) },
  /** The wordmark without the branch line, top right. */
  wordmark: { x: px(198), y: px(14), width: px(212) },
  /** «فرع …»: an espresso pill centred under the wordmark, as wide as its text plus padding. */
  branchPill: {
    centerX: px(304),
    y: px(56),
    height: px(27),
    padding: px(16),
    maxWidth: px(212),
    size: px(13.5),
    baseline: px(74.34),
  },
  /** «هيوصلك لحلمك», centred under the pill. */
  slogan: { centerX: px(304), baseline: px(104.46), size: px(17), maxWidth: px(212) },
  /** The full-width white strip that holds the bars (left) and the ID (right). */
  strip: { x: px(18), y: px(124), width: px(392), height: px(68), radius: px(12) },
  /** The Code 128: 1.35 px a module and 46 px tall, from the strip's 18 px padding. */
  barcode: { x: px(36), centerY: px(158), height: px(46), module: px(1.35), quietModules: 10 },
  /**
   * The ID, right-aligned in the strip with the mockup's 3.5 px letter spacing (its last
   * glyph ends 3.5 px before the padding, as CSS spacing trails it). The baseline centres
   * Geist's capitals (0.71 em) on the strip, as the mockup's Inter capitals are.
   */
  id: { right: px(388.5), baseline: px(164.04), size: px(17), tracking: px(3.5) },
  /** The espresso band along the bottom edge. */
  band: { y: px(204), height: px(66) },
  /** The phones, on one centred line split by orange bars, the phone icon on their right. */
  phones: { centerY: px(227.1), baseline: px(231.3), size: px(12), icon: px(12), gap: px(7), barMargin: px(5) },
  /** The address under them, smaller, the pin on its right. */
  address: { centerY: px(247.76), baseline: px(251.52), size: px(10.5), icon: px(11), gap: px(6) },
  /** Either band line shrinks to fit this. */
  bandMaxWidth: px(388),
} as const;

/** The back, one per branch: the artwork draws all but the two QRs, which the PDF draws as vectors. */
export const BACK_SLOTS = {
  /** The white mono falcon, very faint, half off the bottom-left corner. */
  watermark: { x: px(-90), bottom: px(-80), width: px(300), opacity: 0.05 },
  /** The orange stripe down the right edge. */
  stripe: { width: px(8) },
  /** The wordmark for dark grounds, top right. */
  wordmark: { x: px(198), y: px(14), width: px(206) },
  /** «فرع …»: an orange chip, top left. */
  chip: { x: px(20), y: px(18), height: px(25), padding: px(16), maxWidth: px(170), size: px(12.5), baseline: px(34.98) },
  /** The two white QR plates: «ادخل حسابك» (sign in), then «تابعنا» (links). */
  plates: [
    { x: px(56), y: px(58) },
    { x: px(220), y: px(58) },
  ],
  /** Each plate: the mockup's 132 px code plus its 6 px padding. */
  plate: { size: px(144), radius: px(10) },
  /** White kept around each QR inside its plate, in modules (the standard's four). */
  quietModules: 4,
  /** «ادخل حسابك» under the first plate, with the sign-in icon on its right. */
  loginLabel: { centerX: px(128), centerY: px(216.31), baseline: px(220.62), size: px(12), icon: px(12), gap: px(6) },
  /** «تابعنا» under the second, with the WhatsApp, TikTok and Facebook circles on its left. */
  followLabel: {
    centerX: px(292),
    centerY: px(218.5),
    baseline: px(222.8),
    size: px(12),
    gap: px(6),
    circle: px(19),
    circleGap: px(5),
    icon: px(11),
  },
  /** «الكارت شخصي … لو لقيته كلّمنا: <phone>», centred along the bottom. */
  notes: { centerX: px(210), baseline: px(253.23), size: px(10.5), phoneSize: px(11.5), maxWidth: px(380) },
} as const;

/**
 * Where a QR of `modules` modules sits in plate `i`: as big as the plate allows with
 * `BACK_SLOTS.quietModules` of white on every side, centred.
 */
export function qrPlacement(i: 0 | 1, modules: number): { x: number; y: number; size: number; module: number } {
  const { plates, plate, quietModules } = BACK_SLOTS;
  const unit = plate.size / (modules + 2 * quietModules);
  return { x: plates[i].x + quietModules * unit, y: plates[i].y + quietModules * unit, size: modules * unit, module: unit };
}

export type PartRange = { from: number; to: number; fileName: string };

const pad4 = (n: number) => String(n).padStart(4, "0");

/**
 * The batch's fronts in files of `size` cards. `from`/`to` are card numbers; the file name
 * counts positions in the batch (`front-0001-0500.pdf`), whatever the numbers are.
 */
export function partRanges(first: number, last: number, size = 500): PartRange[] {
  if (!Number.isInteger(first) || !Number.isInteger(last) || last < first) throw new RangeError("bad range");
  if (!Number.isInteger(size) || size < 1) throw new RangeError("bad part size");
  const parts: PartRange[] = [];
  for (let from = first; from <= last; from += size) {
    const to = Math.min(from + size - 1, last);
    const start = from - first + 1;
    parts.push({ from, to, fileName: `front-${pad4(start)}-${pad4(to - first + 1)}.pdf` });
  }
  return parts;
}

/** The batch's codes, `from` to `to`. */
export function codesInRange(prefix: string, from: number, to: number): string[] {
  const out: string[] = [];
  for (let n = from; n <= to; n++) out.push(formatStudentCode(prefix, n));
  return out;
}

/** `ids.csv`: one code per line, in order, `\n` endings, no header. */
export function idsCsv(prefix: string, first: number, last: number): string {
  return codesInRange(prefix, first, last)
    .map((c) => `${c}\n`)
    .join("");
}
