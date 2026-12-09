/**
 * The login form's signals to the letters behind it (the glyph field). The form only
 * dispatches these on `window`; it never waits for anything to listen or animate.
 * Coordinates are viewport pixels (client coordinates).
 */
export const GLYPHS_EVENT = "saqr-glyphs";

export type GlyphsDetail =
  | { kind: "focus" | "blur" }
  | { kind: "type"; x: number; y: number; typed: string }
  | { kind: "fail"; x: number; y: number }
  | { kind: "success"; x: number; y: number };

export function emitGlyphs(detail: GlyphsDetail): void {
  window.dispatchEvent(new CustomEvent<GlyphsDetail>(GLYPHS_EVENT, { detail }));
}

/** The centre of an element's bounding rect, or of the viewport when there is none. */
export function centerOf(el: Element | null): { x: number; y: number } {
  if (!el) return { x: window.innerWidth / 2, y: window.innerHeight / 2 };
  const r = el.getBoundingClientRect();
  return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
}
