import { describe, expect, it } from "vitest";
import {
  GLYPH_POOL,
  MAX_GLYPHS,
  MAX_TYPED,
  MIN_GLYPHS,
  ORANGE_RATE,
  glyphCount,
  isOrange,
  pickSpawnGlyphs,
  toLocalPoint,
  trimTyped,
} from "@/components/glyphs/glyphs";

/** A small seeded PRNG (mulberry32), so the "random" runs are repeatable. */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describe("glyph constants", () => {
  it("uses the spec's tuning values", () => {
    expect(MIN_GLYPHS).toBe(60);
    expect(MAX_GLYPHS).toBe(110);
    expect(MAX_TYPED).toBe(40);
    expect(ORANGE_RATE).toBe(1 / 8);
  });

  it("has a pool of distinct, non-empty glyphs including Arabic, both digit sets and symbols", () => {
    expect(GLYPH_POOL.length).toBeGreaterThan(40);
    expect(new Set(GLYPH_POOL).size).toBe(GLYPH_POOL.length);
    for (const g of GLYPH_POOL) expect(g.length).toBeGreaterThan(0);
    // Arabic letters (U+0621-U+064A).
    const isArabicLetter = (g: string) => {
      const cp = g.codePointAt(0) ?? 0;
      return g.length === 1 && cp >= 0x0621 && cp <= 0x064a;
    };
    expect(GLYPH_POOL.some(isArabicLetter)).toBe(true);
    // Every Arabic-Indic digit U+0660-U+0669 and every Western digit.
    for (let cp = 0x0660; cp <= 0x0669; cp++) {
      expect(GLYPH_POOL).toContain(String.fromCodePoint(cp));
    }
    for (let d = 0; d <= 9; d++) expect(GLYPH_POOL).toContain(String(d));
    expect(GLYPH_POOL).toContain("π");
    expect(GLYPH_POOL).toContain("∑");
  });
});

describe("glyphCount", () => {
  it("returns the minimum on a phone and the maximum on a 4K screen", () => {
    expect(glyphCount(375, 812)).toBe(60);
    expect(glyphCount(3840, 2160)).toBe(110);
  });

  it("is monotonic in between and always within the bounds", () => {
    let prev = glyphCount(375, 812);
    for (let w = 375; w <= 3840; w += 15) {
      const h = Math.round(812 + ((w - 375) / (3840 - 375)) * (2160 - 812));
      const n = glyphCount(w, h);
      expect(n).toBeGreaterThanOrEqual(prev);
      expect(n).toBeGreaterThanOrEqual(MIN_GLYPHS);
      expect(n).toBeLessThanOrEqual(MAX_GLYPHS);
      expect(Number.isInteger(n)).toBe(true);
      prev = n;
    }
  });

  it("scales with the area: round(width*height / 14000) in range", () => {
    expect(glyphCount(1280, 800)).toBe(Math.round((1280 * 800) / 14000));
  });
});

describe("pickSpawnGlyphs never returns the typed character", () => {
  const sources: Array<[string, () => () => number]> = [
    ["rng() === 0", () => () => 0],
    ["rng() === 0.999999", () => () => 0.999999],
  ];

  for (const [name, make] of sources) {
    it(`for every pool glyph, with ${name}`, () => {
      for (const g of GLYPH_POOL) {
        const rng = make();
        const picked = pickSpawnGlyphs(g, rng);
        expect(picked).toHaveLength(2);
        for (const p of picked) {
          expect(p).not.toBe(g);
          expect(GLYPH_POOL).toContain(p);
        }
      }
    });
  }

  it("for every pool glyph, over 10,000 seeded values", () => {
    const rng = mulberry32(20261208);
    for (let i = 0; i < 10_000; i++) {
      const g = GLYPH_POOL[i % GLYPH_POOL.length];
      const [a, b] = pickSpawnGlyphs(g, rng);
      expect(a).not.toBe(g);
      expect(b).not.toBe(g);
    }
  });

  it("even when the random source misbehaves (exactly 1, or out of range)", () => {
    for (const v of [1, 1.5, -0.2]) {
      for (const g of GLYPH_POOL) {
        const [a, b] = pickSpawnGlyphs(g, () => v);
        expect(a).not.toBe(g);
        expect(b).not.toBe(g);
        expect(GLYPH_POOL).toContain(a);
        expect(GLYPH_POOL).toContain(b);
      }
    }
  });

  it("returns two pool glyphs for a typed character that is not in the pool", () => {
    const rng = mulberry32(7);
    for (const typed of ["x", "@", "", " "]) {
      const picked = pickSpawnGlyphs(typed, rng);
      expect(picked).toHaveLength(2);
      for (const p of picked) expect(GLYPH_POOL).toContain(p);
    }
  });
});

describe("pickSpawnGlyphs never returns a glyph containing the typed character (Ruling R9)", () => {
  /** Every character of every pool glyph, in both cases. */
  const typedChars = [
    ...new Set(
      GLYPH_POOL.flatMap((g) => Array.from(g)).flatMap((c) => [c, c.toLowerCase(), c.toUpperCase()]),
    ),
  ];
  const contains = (glyph: string, typed: string) =>
    glyph.toLowerCase().includes(typed.toLowerCase());

  it("for every character of every glyph, in both cases, across the whole range of rng", () => {
    for (const typed of typedChars) {
      for (const v of [0, 0.25, 0.5, 0.75, 0.999999, 1, -1]) {
        const picked = pickSpawnGlyphs(typed, () => v);
        for (const p of picked) {
          expect(GLYPH_POOL).toContain(p);
          expect(contains(p, typed), `${p} contains ${typed}`).toBe(false);
        }
      }
    }
  });

  it("covers the reviewer's examples: x, a and s", () => {
    const rng = mulberry32(9);
    for (let i = 0; i < 2_000; i++) {
      for (const typed of ["x", "X", "a", "s", "S", "2", "c"]) {
        for (const p of pickSpawnGlyphs(typed, rng)) expect(contains(p, typed), p).toBe(false);
      }
    }
  });

  it("always has a choice left, so it never returns undefined (empty string included)", () => {
    for (const typed of [...typedChars, "", " ", "@"]) {
      const [a, b] = pickSpawnGlyphs(typed, () => 0.5);
      expect(a).toBeTypeOf("string");
      expect(b).toBeTypeOf("string");
      expect(GLYPH_POOL).toContain(a);
      expect(GLYPH_POOL).toContain(b);
    }
  });
});

describe("trimTyped", () => {
  it("keeps the newest MAX_TYPED items (the end of the list)", () => {
    const list = Array.from({ length: 45 }, (_, i) => i);
    expect(trimTyped(list)).toEqual(list.slice(5));
    expect(trimTyped(list)).toHaveLength(40);
  });

  it("leaves a short list as it is", () => {
    expect(trimTyped([1, 2, 3])).toEqual([1, 2, 3]);
    expect(trimTyped([])).toEqual([]);
  });
});

describe("isOrange", () => {
  it("is true below ORANGE_RATE and false above", () => {
    expect(isOrange(() => 0.1)).toBe(true);
    expect(isOrange(() => 0.2)).toBe(false);
  });
});

describe("toLocalPoint", () => {
  it("measures a pointer from the container's top-left corner", () => {
    expect(toLocalPoint(300, 220, { left: 100, top: 40 })).toEqual({ x: 200, y: 180 });
  });
  it("goes negative above and before the container", () => {
    expect(toLocalPoint(50, 10, { left: 100, top: 40 })).toEqual({ x: -50, y: -30 });
  });
});
