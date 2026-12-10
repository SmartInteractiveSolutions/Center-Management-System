import { formatStudentCode } from "@/lib/student-code";

/**
 * The student card's geometry. Pure, so the PDF builder, the artwork and the tests share it.
 *
 * Sizes are in millimetres from the card's top-left corner (the cut line, not the bleed).
 * The approved mockup (design A, back A2) is drawn at 5 px per mm, so values below are
 * written as `px(…)` with the mockup's own numbers, which keeps them easy to compare.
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

/**
 * Where the PDF draws each card's own codes on back A2, over the static artwork. The artwork
 * (`backStaticSvg`) draws the boxes these sit in from the same numbers.
 */
export const BACK_SLOTS = {
  /** The dark panel on the left, and the orange line on its edge. */
  panel: { width: px(170), stripe: px(4) },
  /** The white box in the dark panel (the mockup's 122 px box), holding the QR. */
  qrBox: { x: px(24), y: px(28), size: px(122), radius: px(12) },
  /**
   * The QR itself, its modules edge to edge, centred in the box: 96 px rather than the
   * mockup's 106, so the white around it is a quiet zone of 13 px, 2.8 modules (ruling R11).
   */
  qr: { x: px(37), y: px(41), size: px(96) },
  /** The ID under the QR, centred, in Helvetica Bold; shrunk if a long prefix would overflow. */
  id: { centerX: px(85), baseline: px(176.5), size: px(19), tracking: px(2), maxWidth: px(118) },
  /** «وجّه الكاميرا هنا», centred under the ID. */
  cameraHint: { centerX: px(85), baseline: px(246.3), size: px(10) },
  /** The cream side: from here to the right margin. */
  side: { left: px(196), right: px(404) },
  /** The light wordmark, right-aligned, and the «كارت الطالب · فرع …» line under it. */
  wordmark: { width: px(170), top: px(26) },
  branchLine: { baseline: px(80), size: px(11) },
  /** The white box for the Code 128, and the bars centred in it. */
  barcodeBox: { x: px(196), y: px(118), width: px(208), height: px(62), radius: px(8) },
  barcode: { height: px(46), module: px(1.3), quietModules: 10 },
  /** The two closing lines, right-aligned. */
  notes: { baselines: [px(233.7), px(249.7)], size: px(10) },
} as const;

/** The front's layout, also from the mockup. */
export const FRONT_SLOTS = {
  spine: { width: px(10), line: { x: px(16), width: px(2) } },
  emblem: { right: px(20), top: px(18), width: px(196) },
  /** The name without the branch tagline: the mockup's place, 10 px lower to close the tagline's gap. */
  wordmark: { right: px(22), top: px(190.4), width: px(212) },
  label: { right: px(24), baseline: px(247.1), size: px(12) },
} as const;

export type PartRange = { from: number; to: number; fileName: string };

const pad4 = (n: number) => String(n).padStart(4, "0");

/**
 * The batch's backs in files of `size` cards. `from`/`to` are card numbers; the file name
 * counts positions in the batch (`back-0001-0500.pdf`), whatever the numbers are.
 */
export function partRanges(first: number, last: number, size = 500): PartRange[] {
  if (!Number.isInteger(first) || !Number.isInteger(last) || last < first) throw new RangeError("bad range");
  if (!Number.isInteger(size) || size < 1) throw new RangeError("bad part size");
  const parts: PartRange[] = [];
  for (let from = first; from <= last; from += size) {
    const to = Math.min(from + size - 1, last);
    const start = from - first + 1;
    parts.push({ from, to, fileName: `back-${pad4(start)}-${pad4(to - first + 1)}.pdf` });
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
