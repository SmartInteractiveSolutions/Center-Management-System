import { describe, expect, it } from "vitest";
import { qrModules } from "@/lib/cards/codes";
import {
  ARTWORK,
  BACK_SLOTS,
  CARD_MM,
  CARD_TEXT,
  FRONT_SLOTS,
  SAFE_MM,
  bandRows,
  idsCsv,
  pageSizePt,
  partRanges,
  qrPlacement,
  rasterSizePx,
} from "@/lib/cards/layout";

describe("card geometry", () => {
  it("is CR80 with 2 mm bleed: 89.6 × 58 mm in points", () => {
    expect(CARD_MM).toEqual({ width: 85.6, height: 54, bleed: 2, corner: 3.18 });
    const { width, height } = pageSizePt();
    expect(width).toBeCloseTo((89.6 * 72) / 25.4, 6);
    expect(height).toBeCloseTo((58 * 72) / 25.4, 6);
  });

  it("rasterises the bleed page at 600 dpi", () => {
    expect(rasterSizePx()).toEqual({ width: 2117, height: 1370 });
  });
});

describe("the QRs' place on the back", () => {
  it("each sits square in its white plate, four modules of quiet zone on every side, even for a long URL", () => {
    const { plates, plate } = BACK_SLOTS;
    for (const url of ["https://saqr.example/ar/login", `https://${"a".repeat(60)}.example/ar/links`]) {
      const modules = qrModules(url).length;
      for (const i of [0, 1] as const) {
        const qr = qrPlacement(i, modules);
        expect(qr.size).toBeCloseTo(modules * qr.module, 9);
        const margins = [qr.x - plates[i].x, plates[i].x + plate.size - (qr.x + qr.size), qr.y - plates[i].y];
        for (const m of margins) expect(m / qr.module).toBeCloseTo(4, 9);
      }
      // Still printable by a phone camera: a module of at least half a millimetre.
      expect(qrPlacement(0, modules).module).toBeGreaterThanOrEqual(0.5);
    }
  });

  it("the plates are the mockup's: 144 px at (56, 58) and (220, 58)", () => {
    expect(BACK_SLOTS.plates).toEqual([
      { x: 56 / 5, y: 58 / 5 },
      { x: 220 / 5, y: 58 / 5 },
    ]);
    expect(BACK_SLOTS.plate.size).toBe(144 / 5);
  });
});

describe("the front's strip", () => {
  it("is the mockup's: full width at 124 px, 68 px tall, the bars from its 18 px padding", () => {
    expect(FRONT_SLOTS.strip).toEqual({ x: 18 / 5, y: 124 / 5, width: 392 / 5, height: 68 / 5, radius: 12 / 5 });
    expect(FRONT_SLOTS.barcode.x - FRONT_SLOTS.strip.x).toBeGreaterThanOrEqual(10 * FRONT_SLOTS.barcode.module);
  });

  it("draws a module of 0.254 mm: three dots of a 300 dpi printer", () => {
    expect(FRONT_SLOTS.barcode.module).toBe(0.254);
    expect((FRONT_SLOTS.barcode.module / 25.4) * 300).toBeCloseTo(3, 9);
  });
});

/** A box on the card, in mm from its top-left corner. */
type Box = { name: string; left: number; top: number; right: number; bottom: number };

/** An image's inked part: its slot less the file's transparent margins. */
function inked(
  name: string,
  slot: { x: number; y: number; width: number },
  art: { ratio: number; visible: { left: number; top: number; right: number; bottom: number } },
): Box {
  const height = slot.width * art.ratio;
  return {
    name,
    left: slot.x + art.visible.left * slot.width,
    top: slot.y + art.visible.top * height,
    right: slot.x + art.visible.right * slot.width,
    bottom: slot.y + art.visible.bottom * height,
  };
}

/** A centred text line at its widest, from its glyphs' highest ink to their lowest. */
function line(name: string, centerX: number, maxWidth: number, baseline: number, size: number, descentEm: number = CARD_TEXT.descentEm): Box {
  return {
    name,
    left: centerX - maxWidth / 2,
    right: centerX + maxWidth / 2,
    top: baseline - CARD_TEXT.ascentEm * size,
    bottom: baseline + descentEm * size,
  };
}

const rect = (name: string, x: number, y: number, w: number, h: number): Box => ({ name, left: x, top: y, right: x + w, bottom: y + h });

describe("the safe zone", () => {
  const f = FRONT_SLOTS;
  const b = BACK_SLOTS;
  const mid = CARD_MM.width / 2;

  /** Every visible mark of both sides; the backgrounds, the band, the stripe and the faint watermarks may bleed. */
  function marks(): Box[] {
    const front: Box[] = [
      inked("front emblem", f.emblem, ARTWORK.emblem),
      inked("front wordmark", f.wordmark, ARTWORK.wordmark),
      rect("branch pill", f.branchPill.centerX - f.branchPill.maxWidth / 2, f.branchPill.y, f.branchPill.maxWidth, f.branchPill.height),
      line("slogan", f.slogan.centerX, f.slogan.maxWidth, f.slogan.baseline, f.slogan.size),
      rect("strip", f.strip.x, f.strip.y, f.strip.width, f.strip.height),
    ];
    // The band, for every address layout planAddress can choose.
    const layouts: [1 | 2, number][] = [];
    for (let px = 8; px <= 10.5; px += 0.25) layouts.push([1, px / 5]);
    for (let px = 8; px <= 9; px += 0.25) layouts.push([2, px / 5]);
    for (const [lines, size] of layouts) {
      const rows = bandRows(lines, size);
      const p = f.phones;
      front.push(
        line(`phones (${lines} × ${size})`, mid, f.bandMaxWidth, rows.phonesBaseline, p.size, CARD_TEXT.digitDescentEm),
        rect(`phone icon (${lines} × ${size})`, mid, rows.phonesCenterY - p.icon / 2, 0, p.icon),
        ...rows.addressBaselines.map((baseline, i) => line(`address line ${i + 1} (${lines} × ${size})`, mid, f.bandMaxWidth, baseline, size)),
      );
      // Two lines never touch: the first's lowest ink is above the second's highest.
      if (lines === 2) {
        const [first, second] = rows.addressBaselines;
        expect(first + CARD_TEXT.descentEm * size).toBeLessThan(second - CARD_TEXT.ascentEm * size + 0.5 * size);
      }
      // And the column stays in the band.
      expect(rows.phonesCenterY - p.height / 2).toBeGreaterThanOrEqual(f.band.y);
    }
    const back: Box[] = [
      inked("back wordmark", b.wordmark, ARTWORK.wordmark),
      rect("chip", b.chip.x, b.chip.y, b.chip.maxWidth, b.chip.height),
      ...b.plates.map((p, i) => rect(`plate ${i + 1}`, p.x, p.y, b.plate.size, b.plate.size)),
      line("sign-in label", b.loginLabel.centerX, b.plate.size, b.loginLabel.baseline, b.loginLabel.size),
      line("follow label", b.followLabel.centerX, b.plate.size, b.followLabel.baseline, b.followLabel.size),
      line("lost-card line", b.notes.centerX, b.notes.maxWidth, b.notes.baseline, b.notes.size),
      line("lost-card phone", b.notes.centerX, b.notes.maxWidth, b.notes.baseline, b.notes.phoneSize, CARD_TEXT.digitDescentEm),
    ];
    return [...front, ...back];
  }

  it("keeps every visible mark at least 3 mm inside the cut, the transparent margins of the files allowed for", () => {
    expect(SAFE_MM).toBe(3);
    const outside = marks().filter(
      (m) =>
        m.left < SAFE_MM - 1e-9 ||
        m.top < SAFE_MM - 1e-9 ||
        m.right > CARD_MM.width - SAFE_MM + 1e-9 ||
        m.bottom > CARD_MM.height - SAFE_MM + 1e-9,
    );
    expect(outside.map((m) => m.name)).toEqual([]);
  });

  it("moves only what the mockup put too close: the emblem down 5.5 px, the lost-card line up 2.9 px", () => {
    expect(f.emblem).toEqual({ x: 18 / 5, y: 11.5 / 5, width: 150 / 5 });
    // The emblem's cap tip, the closest ink to the top edge, now sits at 3 mm to within 0.1 mm.
    expect(inked("emblem", f.emblem, ARTWORK.emblem).top).toBeLessThan(SAFE_MM + 0.1);
    expect(f.wordmark).toEqual({ x: 198 / 5, y: 14 / 5, width: 212 / 5 });
    expect(b.notes.baseline).toBe(250.3 / 5);
  });
});

describe("partRanges", () => {
  it("splits 5000 cards into ten files of 500, named by position", () => {
    const parts = partRanges(1, 5000);
    expect(parts).toHaveLength(10);
    expect(parts[0]).toEqual({ from: 1, to: 500, fileName: "front-0001-0500.pdf" });
    expect(parts[1]).toEqual({ from: 501, to: 1000, fileName: "front-0501-1000.pdf" });
    expect(parts[9]).toEqual({ from: 4501, to: 5000, fileName: "front-4501-5000.pdf" });
  });

  it("numbers file names from the batch's first card, not the card number", () => {
    expect(partRanges(5001, 5003)).toEqual([{ from: 5001, to: 5003, fileName: "front-0001-0003.pdf" }]);
    const parts = partRanges(1001, 2200);
    expect(parts.map((p) => p.fileName)).toEqual(["front-0001-0500.pdf", "front-0501-1000.pdf", "front-1001-1200.pdf"]);
    expect(parts[2]).toMatchObject({ from: 2001, to: 2200 });
  });

  it("takes another part size, and a one-card batch is one part", () => {
    expect(partRanges(7, 7)).toEqual([{ from: 7, to: 7, fileName: "front-0001-0001.pdf" }]);
    expect(partRanges(1, 5, 2).map((p) => [p.from, p.to])).toEqual([
      [1, 2],
      [3, 4],
      [5, 5],
    ]);
  });
});

describe("idsCsv", () => {
  it("is one code per line, \\n endings, no header", () => {
    expect(idsCsv("M", 1, 3)).toBe("M-000001\nM-000002\nM-000003\n");
    expect(idsCsv("ABC", 999999, 999999)).toBe("ABC-999999\n");
  });
});
