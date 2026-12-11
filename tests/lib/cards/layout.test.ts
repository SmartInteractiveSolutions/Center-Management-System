import { describe, expect, it } from "vitest";
import { qrModules } from "@/lib/cards/codes";
import { BACK_SLOTS, CARD_MM, FRONT_SLOTS, idsCsv, pageSizePt, partRanges, qrPlacement, rasterSizePx } from "@/lib/cards/layout";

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
