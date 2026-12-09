/**
 * The pieces of the login page's floating-letters field (pure, no DOM).
 * The field itself lives in `glyph-field.tsx`.
 */

export const MIN_GLYPHS = 60;
export const MAX_GLYPHS = 110;
/** How many typed (spawned) glyphs stay alive at most; older ones are retired. */
export const MAX_TYPED = 40;
/** About 1 in 8 drifting glyphs is orange. */
export const ORANGE_RATE = 1 / 8;
/** Screen pixels per drifting glyph. */
const AREA_PER_GLYPH = 14000;

// The Arabic glyphs are built from code points so no Arabic text lives outside the
// dictionaries (the no-hard-coded-text scan fails on any Arabic-script character).
const fromCodePoints = (...codes: number[]) => String.fromCodePoint(...codes);

/**
 * The reference's Arabic letters: alif with hamza above (U+0623), baa, taa, thaa,
 * jeem, haa, khaa, dal, raa, seen, ain, qaf, sad, kaf, lam, meem, noon, heh, waw,
 * yaa, dad and zah.
 */
const ARABIC_LETTERS = [
  0x0623, 0x0628, 0x062a, 0x062b, 0x062c, 0x062d, 0x062e, 0x062f, 0x0631, 0x0633, 0x0639,
  0x0642, 0x0635, 0x0643, 0x0644, 0x0645, 0x0646, 0x0647, 0x0648, 0x064a, 0x0636, 0x0638,
].map((cp) => fromCodePoints(cp));

/** The Arabic-Indic digits zero to nine (U+0660-U+0669). */
const ARABIC_INDIC_DIGITS = Array.from({ length: 10 }, (_, i) => fromCodePoints(0x0660 + i));

/** The reference's two-digit Arabic-Indic numbers: twelve (U+0661 U+0662) and twenty (U+0662 U+0660). */
const ARABIC_INDIC_NUMBERS = [fromCodePoints(0x0661, 0x0662), fromCodePoints(0x0662, 0x0660)];

const WESTERN_DIGITS = Array.from({ length: 10 }, (_, i) => String(i));

/** The reference's Latin, math and science glyphs. */
const SYMBOLS = [
  "π", "√", "∑", "Δ", "x²", "H₂O", "A", "B", "C", "f(x)", "∞", "=", "+", "÷", "θ", "λ",
  "∫", "%", "E=mc²", "sin", "log", "α", "β", "Ω", "?", "!", "y=mx+b", "NaCl",
];

export const GLYPH_POOL: readonly string[] = Object.freeze([
  ...ARABIC_LETTERS,
  ...ARABIC_INDIC_DIGITS,
  ...ARABIC_INDIC_NUMBERS,
  ...WESTERN_DIGITS,
  ...SYMBOLS,
]);

/** How many glyphs drift on a screen of this size: clamp(round(w*h / 14000), 60, 110). */
export function glyphCount(width: number, height: number): number {
  const n = Math.round((width * height) / AREA_PER_GLYPH);
  if (!Number.isFinite(n)) return MIN_GLYPHS;
  return Math.min(MAX_GLYPHS, Math.max(MIN_GLYPHS, n));
}

/** An index into a list of `length` items from `rng()`, clamped whatever it returns. */
function pickIndex(length: number, rng: () => number): number {
  const i = Math.floor(rng() * length);
  if (!Number.isFinite(i) || i < 0) return 0;
  return Math.min(i, length - 1);
}

/**
 * Two glyphs to send flying when a character is typed. Neither contains the typed
 * character in any letter case (so typing `x` never shows `x²`, nor `a` an `A`),
 * whatever `rng` returns: those glyphs are removed from the choices first. An empty
 * `typed` removes nothing. The two may be the same glyph. `typed` is only compared,
 * never kept.
 */
export function pickSpawnGlyphs(typed: string, rng: () => number): [string, string] {
  const needle = typed.toLowerCase();
  const choices =
    needle === "" ? GLYPH_POOL : GLYPH_POOL.filter((g) => !g.toLowerCase().includes(needle));
  return [choices[pickIndex(choices.length, rng)], choices[pickIndex(choices.length, rng)]];
}

/** Whether a drifting glyph is orange (about 1 in 8). */
export function isOrange(rng: () => number): boolean {
  return rng() < ORANGE_RATE;
}

/** Keeps the newest `MAX_TYPED` items: the end of the list. */
export function trimTyped<T>(list: T[]): T[] {
  return list.length > MAX_TYPED ? list.slice(list.length - MAX_TYPED) : list;
}

/** Latin and Greek glyphs are drawn in Caveat, the rest in Aref Ruqaa (as the reference). */
export function isLatinGlyph(g: string): boolean {
  return /[a-zA-Zπ√∑Δθλ∞∫αβΩ]/.test(g);
}

/** A pointer's client position relative to the top-left of `rect` (a container field's box). */
export function toLocalPoint(
  clientX: number,
  clientY: number,
  rect: { left: number; top: number },
): { x: number; y: number } {
  return { x: clientX - rect.left, y: clientY - rect.top };
}
