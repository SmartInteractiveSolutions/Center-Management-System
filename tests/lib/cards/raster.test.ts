import { describe, expect, it } from "vitest";
import { coversCodePoint, pixelHash } from "@/lib/cards/raster";

describe("coversCodePoint", () => {
  // next/font's Cairo subsets, as the page declares them.
  const arabic = "U+6??, U+750-77F, U+200C-200E, U+FB50-FDFF";
  const latin = "U+0-FF, U+131, U+2000-206F";

  it("reads ranges, single points and ? wildcards", () => {
    expect(coversCodePoint(arabic, 0x0643)).toBe(true); // kaf, through U+6??
    expect(coversCodePoint(arabic, 0x0030)).toBe(false);
    expect(coversCodePoint(latin, 0x0030)).toBe(true);
    expect(coversCodePoint(latin, 0x0131)).toBe(true);
    expect(coversCodePoint(latin, 0x0643)).toBe(false);
    expect(coversCodePoint("u+0627", 0x0627)).toBe(true);
  });

  it("an empty range covers everything, a malformed one nothing", () => {
    expect(coversCodePoint("", 0x0643)).toBe(true);
    expect(coversCodePoint("arabic", 0x0643)).toBe(false);
  });
});

describe("pixelHash", () => {
  it("is the same for the same pixels and changes when one pixel does", () => {
    const a = new Uint8ClampedArray(64 * 64 * 4).fill(200);
    const b = new Uint8ClampedArray(a);
    expect(pixelHash(a)).toBe(pixelHash(b));
    b[4 * 1000 + 2] = 201;
    expect(pixelHash(a)).not.toBe(pixelHash(b));
  });
});
