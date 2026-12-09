"use client";

import { useEffect, useRef } from "react";
import { GLYPHS_EVENT, type GlyphsDetail } from "./glyph-events";
import {
  GLYPH_POOL,
  glyphCount,
  isLatinGlyph,
  isOrange,
  pickSpawnGlyphs,
  toLocalPoint,
  trimTyped,
} from "./glyphs";

/** What the field sizes itself to: the window (the login) or its own box (a section). */
export type GlyphBounds = "viewport" | "container";

const measureFor = (field: HTMLElement, bounds: GlyphBounds) => (): { w: number; h: number } => {
  if (bounds === "viewport") return { w: innerWidth, h: innerHeight };
  const r = field.getBoundingClientRect();
  return { w: r.width, h: r.height };
};

// Tuning constants, as in login-reference.html. Speeds are pixels per millisecond.
const DRIFT_VX = 0.03;
const DRIFT_VY = 0.026;
const SETTLE = 0.02; // how fast a glyph eases back to its drift after a burst or a shock
const FADE = 0.04; // how fast opacity eases to its resting value
const FOCUS_BOOST = 1.5; // brightening while a field is focused
const MAX_DT = 40;
const WRAP_OUT = 80;
const WRAP_IN = 60;
const REPEL_RADIUS = 150;
const REPEL_PUSH = 95;
const REPEL_EASE = 0.1;
const SPAWN_ORANGE_RATE = 0.5;
const SHOCK_RADIUS = 700;
const SHOCK_FORCE = 0.9;
const IMPLODE_MS = 1300;
const IMPLODE_PULL = 0.006;
const IMPLODE_FADE = 0.0016;
const IMPLODE_NEAR = 120;
const RESIZE_DEBOUNCE_MS = 200;
const OFF = -9999;

const SPAN_CLASS =
  "absolute top-0 start-0 font-extrabold whitespace-nowrap will-change-[transform,opacity] transition-[color] duration-600 motion-reduce:transition-none";
const ORANGE_CLASS = "text-brand-500";
const LATIN_FONT = "font-(family-name:--font-caveat)";
const ARABIC_FONT = "font-(family-name:--font-aref-ruqaa)";

interface Glyph {
  el: HTMLSpanElement;
  x: number;
  y: number;
  vx: number;
  vy: number;
  dvx: number; // the drift it settles back to
  dvy: number;
  ox: number; // pointer-repel offset
  oy: number;
  base: number; // resting opacity
  a: number;
  rot: number;
  spin: number;
}

interface GlyphOptions {
  glyph?: string;
  x?: number;
  y?: number;
  vx?: number;
  vy?: number;
  orange?: boolean;
  size?: number;
  a?: number;
}

const rand = Math.random;

function makeGlyph(field: HTMLElement, w: number, h: number, opts: GlyphOptions = {}): Glyph {
  const glyph = opts.glyph ?? GLYPH_POOL[Math.floor(rand() * GLYPH_POOL.length)] ?? GLYPH_POOL[0];
  const orange = opts.orange ?? isOrange(rand);
  const el = document.createElement("span");
  el.textContent = glyph;
  el.className = `${SPAN_CLASS} ${isLatinGlyph(glyph) ? LATIN_FONT : ARABIC_FONT}${orange ? ` ${ORANGE_CLASS}` : ""}`;
  el.style.fontSize = `${opts.size ?? 14 + rand() * 38}px`;
  field.appendChild(el);
  const base = orange ? 0.85 : 0.1 + rand() * 0.38;
  const g: Glyph = {
    el,
    x: opts.x ?? rand() * w,
    y: opts.y ?? rand() * h,
    vx: opts.vx ?? (rand() - 0.5) * DRIFT_VX,
    vy: opts.vy ?? (rand() - 0.5) * DRIFT_VY,
    dvx: (rand() - 0.5) * DRIFT_VX,
    dvy: (rand() - 0.5) * DRIFT_VY,
    ox: 0,
    oy: 0,
    base,
    a: opts.a ?? base,
    rot: (rand() - 0.5) * 20,
    spin: (rand() - 0.5) * 0.01,
  };
  // Placed at once, so it never shows at the corner before the next frame (or at all, when still).
  draw(g);
  return g;
}

function draw(g: Glyph): void {
  g.el.style.opacity = g.a.toFixed(3);
  g.el.style.transform = `translate(${(g.x + g.ox).toFixed(1)}px, ${(g.y + g.oy).toFixed(1)}px) rotate(${g.rot.toFixed(1)}deg)`;
}

/** Adds or removes drifting glyphs so there are `glyphCount(w, h)` of them. */
function fitCount(field: HTMLElement, list: Glyph[], w: number, h: number): void {
  const want = glyphCount(w, h);
  while (list.length > want) list.pop()?.el.remove();
  while (list.length < want) list.push(makeGlyph(field, w, h));
}

function readDetail(e: Event): GlyphsDetail | null {
  const d = (e as CustomEvent<unknown>).detail;
  if (!d || typeof d !== "object" || !("kind" in d)) return null;
  return d as GlyphsDetail;
}

const finite = (...n: unknown[]) => n.every((v) => typeof v === "number" && Number.isFinite(v));

/** Reduced motion: the glyphs are drawn once, in place; nothing moves or reacts. */
function startStill(field: HTMLElement, bounds: GlyphBounds): () => void {
  const measure = measureFor(field, bounds);
  const drifting: Glyph[] = [];
  const size = measure();
  fitCount(field, drifting, size.w, size.h);
  let resizeTimer: number | undefined;
  const onResize = () => {
    clearTimeout(resizeTimer);
    resizeTimer = window.setTimeout(() => {
      const m = measure();
      fitCount(field, drifting, m.w, m.h);
    }, RESIZE_DEBOUNCE_MS);
  };
  const observer = bounds === "container" ? new ResizeObserver(onResize) : null;
  if (observer) observer.observe(field);
  else addEventListener("resize", onResize, { passive: true });
  return () => {
    clearTimeout(resizeTimer);
    if (observer) observer.disconnect();
    else removeEventListener("resize", onResize);
    for (const g of drifting) g.el.remove();
  };
}

/** The moving field: drift, pointer repel, focus brightening, typed glyphs, blow-out, implode. */
function startMoving(field: HTMLElement, bounds: GlyphBounds): () => void {
  const measure = measureFor(field, bounds);
  let { w, h } = measure();
  const drifting: Glyph[] = [];
  let typed: Glyph[] = [];
  fitCount(field, drifting, w, h);

  let mx = OFF;
  let my = OFF;
  let boost = 1;
  let implodeUntil = 0;
  let cx = 0;
  let cy = 0;
  let last = performance.now();
  let frameId = 0;
  let onScreen = true; // only ever false for a container field scrolled out of view
  // Container mode: the field's box in client pixels, cached so pointermove stays cheap.
  let rect = bounds === "container" ? field.getBoundingClientRect() : null;
  const refreshRect = () => {
    if (bounds === "container") rect = field.getBoundingClientRect();
  };
  // Event and pointer coordinates are viewport pixels; a container field works in its own box.
  const toLocal = (x: number, y: number) => (rect ? toLocalPoint(x, y, rect) : { x, y });

  const step = (g: Glyph, dt: number, imploding: boolean) => {
    if (imploding) {
      const dx = cx - g.x;
      const dy = cy - g.y;
      const d = Math.hypot(dx, dy) || 1;
      g.vx += (dx / d) * IMPLODE_PULL * dt;
      g.vy += (dy / d) * IMPLODE_PULL * dt;
      g.a = Math.max(0, g.a - IMPLODE_FADE * dt * (d < IMPLODE_NEAR ? 4 : 1));
    } else {
      g.vx += (g.dvx - g.vx) * SETTLE;
      g.vy += (g.dvy - g.vy) * SETTLE;
      g.a += (g.base * boost - g.a) * FADE;
    }
    g.x += g.vx * dt;
    g.y += g.vy * dt;
    g.rot += g.spin * dt;
    if (!imploding) {
      if (g.x < -WRAP_OUT) g.x = w + WRAP_IN;
      else if (g.x > w + WRAP_OUT) g.x = -WRAP_IN;
      if (g.y < -WRAP_OUT) g.y = h + WRAP_IN;
      else if (g.y > h + WRAP_OUT) g.y = -WRAP_IN;
    }
    let tx = 0;
    let ty = 0;
    const dx = g.x - mx;
    const dy = g.y - my;
    const d = Math.hypot(dx, dy);
    if (d < REPEL_RADIUS && d > 0) {
      const k = (REPEL_RADIUS - d) / REPEL_RADIUS;
      tx = (dx / d) * k * REPEL_PUSH;
      ty = (dy / d) * k * REPEL_PUSH;
    }
    g.ox += (tx - g.ox) * REPEL_EASE;
    g.oy += (ty - g.oy) * REPEL_EASE;
    draw(g);
  };

  const frame = (now: number) => {
    const dt = Math.min(now - last, MAX_DT);
    last = now;
    const imploding = now < implodeUntil;
    for (const g of drifting) step(g, dt, imploding);
    for (const g of typed) step(g, dt, imploding);
    frameId = requestAnimationFrame(frame);
  };

  const start = () => {
    if (frameId || document.hidden || !onScreen) return;
    last = performance.now();
    frameId = requestAnimationFrame(frame);
  };
  const stop = () => {
    cancelAnimationFrame(frameId);
    frameId = 0;
  };

  const spawn = (x: number, y: number, glyphs: readonly string[]) => {
    for (const glyph of glyphs) {
      const angle = rand() * Math.PI * 2;
      const speed = 0.25 + rand() * 0.3;
      typed.push(
        makeGlyph(field, w, h, {
          glyph,
          x,
          y,
          vx: Math.cos(angle) * speed,
          vy: Math.sin(angle) * speed - 0.08,
          orange: rand() < SPAWN_ORANGE_RATE,
          size: 16 + rand() * 22,
          a: 1,
        }),
      );
    }
    // Keep the field from filling up: retire the oldest typed glyphs.
    const kept = trimTyped(typed);
    for (const old of typed.slice(0, typed.length - kept.length)) old.el.remove();
    typed = kept;
  };

  const shock = (x: number, y: number) => {
    for (const g of [...drifting, ...typed]) {
      const dx = g.x - x;
      const dy = g.y - y;
      const d = Math.hypot(dx, dy) || 1;
      if (d < SHOCK_RADIUS) {
        const k = (SHOCK_RADIUS - d) / SHOCK_RADIUS;
        g.vx += (dx / d) * k * SHOCK_FORCE;
        g.vy += (dy / d) * k * SHOCK_FORCE;
      }
    }
  };

  const onGlyphs = (e: Event) => {
    const d = readDetail(e);
    if (!d) return;
    switch (d.kind) {
      case "focus":
        boost = FOCUS_BOOST;
        break;
      case "blur":
        boost = 1;
        break;
      case "type":
        // The typed character only excludes itself from the choice; it is never kept.
        if (finite(d.x, d.y)) {
          const p = toLocal(d.x, d.y);
          spawn(p.x, p.y, pickSpawnGlyphs(typeof d.typed === "string" ? d.typed : "", rand));
        }
        break;
      case "fail":
        if (finite(d.x, d.y)) {
          const p = toLocal(d.x, d.y);
          shock(p.x, p.y);
        }
        break;
      case "success":
        if (finite(d.x, d.y)) {
          const p = toLocal(d.x, d.y);
          cx = p.x;
          cy = p.y;
          implodeUntil = performance.now() + IMPLODE_MS;
        }
        break;
    }
  };

  const onPointerMove = (e: PointerEvent) => {
    const p = toLocal(e.clientX, e.clientY);
    mx = p.x;
    my = p.y;
  };
  const onPointerOut = (e: PointerEvent) => {
    if (!e.relatedTarget) mx = my = OFF;
  };
  const onVisibility = () => (document.hidden ? stop() : start());
  let resizeTimer: number | undefined;
  const onResize = () => {
    clearTimeout(resizeTimer);
    resizeTimer = window.setTimeout(() => {
      ({ w, h } = measure());
      fitCount(field, drifting, w, h);
    }, RESIZE_DEBOUNCE_MS);
  };

  addEventListener(GLYPHS_EVENT, onGlyphs);
  addEventListener("pointermove", onPointerMove, { passive: true });
  addEventListener("pointerout", onPointerOut, { passive: true });
  const onBox = () => {
    refreshRect();
    onResize();
  };
  const resizeObserver = bounds === "container" ? new ResizeObserver(onBox) : null;
  const visibility =
    bounds === "container"
      ? new IntersectionObserver((entries) => {
          const entry = entries[entries.length - 1];
          if (!entry) return;
          onScreen = entry.isIntersecting;
          if (onScreen) start();
          else stop();
        })
      : null;
  if (resizeObserver) resizeObserver.observe(field);
  else addEventListener("resize", onResize, { passive: true });
  if (bounds === "container") addEventListener("scroll", refreshRect, { passive: true });
  visibility?.observe(field);
  document.addEventListener("visibilitychange", onVisibility);
  start();

  return () => {
    stop();
    clearTimeout(resizeTimer);
    removeEventListener(GLYPHS_EVENT, onGlyphs);
    removeEventListener("pointermove", onPointerMove);
    removeEventListener("pointerout", onPointerOut);
    if (resizeObserver) resizeObserver.disconnect();
    else removeEventListener("resize", onResize);
    if (bounds === "container") removeEventListener("scroll", refreshRect);
    visibility?.disconnect();
    document.removeEventListener("visibilitychange", onVisibility);
    for (const g of drifting) g.el.remove();
    for (const g of typed) g.el.remove();
  };
}

/**
 * The floating letters behind the login card (spec 5.5). The glyphs take `currentColor`
 * from the layer; orange ones use `brand-500`. Nothing is rendered on the server: the
 * glyphs are created after mount (random positions never meet hydration) and animated
 * by one requestAnimationFrame loop that writes transform and opacity directly.
 */
export function GlyphField({ bounds = "viewport" }: { bounds?: GlyphBounds }) {
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const field = ref.current;
    if (!field) return;
    const motion = matchMedia("(prefers-reduced-motion: reduce)");
    let teardown = motion.matches ? startStill(field, bounds) : startMoving(field, bounds);
    const onMotionChange = () => {
      teardown();
      teardown = motion.matches ? startStill(field, bounds) : startMoving(field, bounds);
    };
    motion.addEventListener("change", onMotionChange);
    return () => {
      motion.removeEventListener("change", onMotionChange);
      teardown();
    };
  }, [bounds]);

  // Pointer and event coordinates are physical client pixels, so the field is laid out
  // left-to-right whatever the page's direction (start-0 is then the left edge).
  return <div ref={ref} dir="ltr" className="absolute inset-0 overflow-hidden" />;
}
