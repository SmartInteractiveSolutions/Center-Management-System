import { describe, expect, it } from "vitest";
import { qrModules } from "@/lib/cards/codes";
import { BACK_SLOTS, CARD_MM, idsCsv, pageSizePt, partRanges, rasterSizePx } from "@/lib/cards/layout";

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

describe("the QR's place on the back", () => {
  it("is centred in its box with at least 2.5 modules of quiet zone, for the longest ID", () => {
    const { qr, qrBox } = BACK_SLOTS;
    const modules = qrModules("ABC-999999").length;
    const margin = qr.x - qrBox.x;
    expect(qr.y - qrBox.y).toBeCloseTo(margin, 6);
    expect(qrBox.x + qrBox.size - (qr.x + qr.size)).toBeCloseTo(margin, 6);
    expect(margin / (qr.size / modules)).toBeGreaterThanOrEqual(2.5);
    // Still the big QR of design A2.
    expect(qr.size).toBeGreaterThanOrEqual(96 / 5);
  });
});

describe("partRanges", () => {
  it("splits 5000 cards into ten files of 500, named by position", () => {
    const parts = partRanges(1, 5000);
    expect(parts).toHaveLength(10);
    expect(parts[0]).toEqual({ from: 1, to: 500, fileName: "back-0001-0500.pdf" });
    expect(parts[1]).toEqual({ from: 501, to: 1000, fileName: "back-0501-1000.pdf" });
    expect(parts[9]).toEqual({ from: 4501, to: 5000, fileName: "back-4501-5000.pdf" });
  });

  it("numbers file names from the batch's first card, not the card number", () => {
    expect(partRanges(5001, 5003)).toEqual([{ from: 5001, to: 5003, fileName: "back-0001-0003.pdf" }]);
    const parts = partRanges(1001, 2200);
    expect(parts.map((p) => p.fileName)).toEqual(["back-0001-0500.pdf", "back-0501-1000.pdf", "back-1001-1200.pdf"]);
    expect(parts[2]).toMatchObject({ from: 2001, to: 2200 });
  });

  it("takes another part size, and a one-card batch is one part", () => {
    expect(partRanges(7, 7)).toEqual([{ from: 7, to: 7, fileName: "back-0001-0001.pdf" }]);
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
