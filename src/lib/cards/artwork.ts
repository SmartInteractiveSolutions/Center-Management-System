import { interpolate, isolate } from "@/i18n/interpolate";
import { ARTWORK, BACK_SLOTS, CARD_MM, FRONT_SLOTS, MOCKUP_PX_PER_MM, PAGE_MM, bandRows } from "./layout";

/**
 * The card's static artwork as SVG strings ("Orange block"): the front's layer under each
 * card's bars and ID, and the back's layer under the two QRs. Pure; the browser rasterises
 * them (`renderArtworkPng`), so it shapes all the Arabic text. Only the bars, the Latin ID
 * and the QRs are drawn later, by the PDF builder. Both sides depend on the branch alone.
 *
 * Units are the mockup's: 5 per mm, so a page with its bleed is 448 × 290 and the card itself
 * sits at (10, 10). An SVG drawn to a canvas can load nothing, so every image and font
 * arrives inline as a data: URL (`CardAssets`).
 */

/** The card's lines, from the Arabic dictionary's `cardArtwork`: cards are Arabic whatever the UI language. */
export type CardArtworkText = {
  branch: string;
  slogan: string;
  login: string;
  follow: string;
  personal: string;
  ifFound: string;
};

/**
 * A line's advance width as the card's font sets it, in the units of `size` (the browser's
 * canvas, with the same font the artwork embeds). Centring a pill or an icon needs it.
 */
export type TextMeasure = (text: string, size: number, weight: number) => number;

/**
 * data: URLs for the images, `@font-face` rules (data: URLs too) for `CARD_FONT_FAMILY`
 * (may be empty), and the measure for that font.
 */
export type CardAssets = {
  emblem: string;
  emblemMono: string;
  wordmarkOnOrange: string;
  wordmarkDark: string;
  fontCss: string;
  measure: TextMeasure;
};

/** The family the inlined Cairo is declared under; system Arabic faces follow if it's missing. */
export const CARD_FONT_FAMILY = "CardCairo";
const FONT_STACK = `${CARD_FONT_FAMILY},Cairo,"Segoe UI",Tahoma,"Noto Sans Arabic","Geeza Pro",Arial,sans-serif`;

const EMBLEM_RATIO = ARTWORK.emblem.ratio;
const EMBLEM_MONO_RATIO = ARTWORK.emblemMono.ratio;
const WORDMARK_RATIO = ARTWORK.wordmark.ratio;

const ESPRESSO = "#1B0F08";
const ORANGE = "#F7941D";
const LIGHT_ORANGE = "#FFC04D";
const CREAM = "#FFF6EA";

const U = MOCKUP_PX_PER_MM;
const PAGE_W = PAGE_MM.width * U;
const PAGE_H = PAGE_MM.height * U;
const BLEED = CARD_MM.bleed * U;
const CARD_W = CARD_MM.width * U;
const CARD_H = CARD_MM.height * U;

/** A length in mm as SVG units, without float noise. */
const s = (mm: number) => Math.round(mm * U * 1000) / 1000;
const num = (v: number) => Math.round(v * 1000) / 1000;

const LRI = String.fromCharCode(0x2066);
const PDI = String.fromCharCode(0x2069);

const ENTITIES: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
/** Text or an attribute value, escaped for XML. */
const esc = (text: string) => text.replace(/[&<>"']/g, (c) => ENTITIES[c]);

/** The mockup's icons (24 × 24). */
const ICONS = {
  phone:
    "M6.6 10.8a15 15 0 006.6 6.6l2.2-2.2a1 1 0 011-.25 11.4 11.4 0 003.6.57 1 1 0 011 1V20a1 1 0 01-1 1A17 17 0 013 4a1 1 0 011-1h3.5a1 1 0 011 1c0 1.25.2 2.45.57 3.57a1 1 0 01-.25 1z",
  pin: "M12 2a7 7 0 00-7 7c0 5.25 7 13 7 13s7-7.75 7-13a7 7 0 00-7-7zm0 9.5A2.5 2.5 0 1112 6.5a2.5 2.5 0 010 5z",
  login: "M10 17l5-5-5-5v3H3v4h7v3zm9-14h-7v2h7v14h-7v2h7a2 2 0 002-2V5a2 2 0 00-2-2z",
  whatsapp:
    "M12 2a10 10 0 00-8.7 14.9L2 22l5.3-1.4A10 10 0 1012 2zm5.4 14.1c-.2.6-1.3 1.2-1.8 1.3-.5 0-1 .3-3.3-.7-2.8-1.1-4.6-4-4.7-4.2-.1-.2-1.1-1.5-1.1-2.9s.7-2.1 1-2.3c.3-.3.6-.3.8-.3h.6c.2 0 .4 0 .6.5l.9 2.1c.1.2.1.4 0 .5l-.3.5-.4.4c-.1.1-.3.3-.1.6.2.3.7 1.2 1.6 2 1.1 1 2 1.3 2.3 1.4.3.2.5.1.6 0l.9-1c.2-.3.4-.2.6-.1l2 .9c.3.1.5.2.5.3.1.2.1.7-.1 1.3z",
  tiktok: "M16.5 3c.3 2.1 1.6 3.6 3.8 3.9v3.2a7 7 0 01-3.8-1.2v6.3a6 6 0 11-6-6c.3 0 .6 0 .9.1v3.2a2.9 2.9 0 102 2.7V3z",
  facebook: "M14 8.5h3V4.6h-3a4.2 4.2 0 00-4.2 4.2v2.1H7.5v3.9h2.3V22h4v-7.2h3.1l.6-3.9h-3.7V9.2c0-.4.3-.7.7-.7z",
} as const;

/**
 * A phone as the card prints it, grouped as the approved mockup: a mobile `0150 080 8467`
 * (4-3-4), a Cairo landline `02 1234 5678`, another 9-digit landline `03 550 0161` (2-3-4).
 * An international `+20…`/`0020…`/`20…` number is read in its local `0…` form first; any
 * other number stays as its digits.
 */
export function cardPhone(digits: string): string {
  let local = digits.replace(/\D/g, "");
  const national = /^(?:00)?20(\d{8,10})$/.exec(local);
  if (national && /^(?:1\d{9}|2\d{8}|[3-9]\d{7})$/.test(national[1])) local = `0${national[1]}`;
  let m: RegExpExecArray | null;
  if ((m = /^(01\d{2})(\d{3})(\d{4})$/.exec(local))) return `${m[1]} ${m[2]} ${m[3]}`;
  if ((m = /^(02)(\d{4})(\d{4})$/.exec(local))) return `${m[1]} ${m[2]} ${m[3]}`;
  if ((m = /^(0[3-9])(\d{3})(\d{4})$/.exec(local))) return `${m[1]} ${m[2]} ${m[3]}`;
  return local;
}

/** The branch's address can't be set on the card even on two lines at the smallest size. */
export class AddressTooLongError extends RangeError {
  constructor() {
    super("the branch address doesn't fit the card");
    this.name = "AddressTooLongError";
  }
}

/** «فرع <branch>», the branch isolated so a Latin name can't reorder the line. */
const branchLine = (text: CardArtworkText, branchName: string) =>
  interpolate(text.branch, { branch: isolate(branchName) });

function svgDocument(defs: string, fontCss: string, body: string): string {
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${num(PAGE_W)}" height="${num(PAGE_H)}" viewBox="0 0 ${num(PAGE_W)} ${num(PAGE_H)}">` +
    `<defs><style><![CDATA[${fontCss}text{font-family:${FONT_STACK}}]]></style>${defs}</defs>` +
    `<g transform="translate(${num(BLEED)} ${num(BLEED)})">${body}</g></svg>`
  );
}

const stopsOf = (stops: [number, string][]) =>
  stops.map(([offset, color]) => `<stop offset="${offset}" stop-color="${color}"/>`).join("");

/** CSS `radial-gradient(rx ry at cx cy, …)` as an SVG gradient in card units. */
function radial(id: string, cx: number, cy: number, rx: number, ry: number, stops: [number, string][]): string {
  return (
    `<radialGradient id="${id}" gradientUnits="userSpaceOnUse" cx="0" cy="0" r="1" ` +
    `gradientTransform="translate(${num(cx)} ${num(cy)}) scale(${num(rx)} ${num(ry)})">${stopsOf(stops)}</radialGradient>`
  );
}

/** CSS `linear-gradient(<angle>deg, …)` over a `w` × `h` box at the card's origin, as CSS sizes its line. */
function linear(id: string, angleDeg: number, w: number, h: number, stops: [number, string][]): string {
  const a = (angleDeg * Math.PI) / 180;
  const [dx, dy] = [Math.sin(a), -Math.cos(a)];
  const half = (Math.abs(w * Math.sin(a)) + Math.abs(h * Math.cos(a))) / 2;
  return (
    `<linearGradient id="${id}" gradientUnits="userSpaceOnUse" x1="${num(w / 2 - dx * half)}" y1="${num(h / 2 - dy * half)}" ` +
    `x2="${num(w / 2 + dx * half)}" y2="${num(h / 2 + dy * half)}">${stopsOf(stops)}</linearGradient>`
  );
}

/** CSS `drop-shadow(0 dy blur rgba(110, 40, 0, opacity))`: an SVG blur is half the CSS radius. */
function shadow(id: string, dy: number, blur: number, opacity: number, region: string): string {
  return (
    `<filter id="${id}" ${region}><feDropShadow dx="0" dy="${dy}" stdDeviation="${blur / 2}" ` +
    `flood-color="#6E2800" flood-opacity="${opacity}"/></filter>`
  );
}

/** A full-bleed rectangle (the card plus 2 mm on each side). */
const bleedRect = (fill: string) =>
  `<rect x="${-BLEED}" y="${-BLEED}" width="${num(PAGE_W)}" height="${num(PAGE_H)}" fill="${fill}"/>`;

const image = (href: string, x: number, y: number, width: number, ratio: number, extra = "") =>
  `<image href="${esc(href)}" x="${num(x)}" y="${num(y)}" width="${num(width)}" height="${num(width * ratio)}"${extra}/>`;

/** A 24-unit icon drawn `size` wide at (x, y). */
const icon = (d: string, x: number, y: number, size: number, fill: string) =>
  `<path transform="translate(${num(x)} ${num(y)}) scale(${num(size / 24)})" d="${d}" fill="${fill}"/>`;

/** One line of text, centred on `cx` (the whole line, whatever its direction). */
const centred = (cx: number, baseline: number, size: number, weight: number, fill: string, dir: "rtl" | "ltr", body: string) =>
  `<text x="${num(cx)}" y="${num(baseline)}" font-size="${num(size)}" font-weight="${weight}" fill="${fill}" ` +
  `direction="${dir}" text-anchor="middle">${body}</text>`;

/** How much a line `width` wide shrinks to fit `max` (1 when it fits). */
const fit = (width: number, max: number) => (width > max ? max / width : 1);

/** A baseline for text shrunk by `k`, so its middle stays on the line's middle. */
const scaledBaseline = (baseline: number, centerY: number, k: number) => centerY + (baseline - centerY) * k;

/** A rounded pill sized to its label, from `left`, or centred on `centerX`; its label shrinks to fit `maxWidth`. */
function pill(
  label: string,
  slot: { y: number; height: number; padding: number; maxWidth: number; size: number; baseline: number },
  place: { left: number } | { centerX: number },
  colors: { fill: string; text: string },
  measure: TextMeasure,
): string {
  const [y, height, padding, maxWidth, size] = [s(slot.y), s(slot.height), s(slot.padding), s(slot.maxWidth), s(slot.size)];
  const k = fit(measure(label, size, 800) + 2 * padding, maxWidth);
  const width = Math.min(measure(label, size * k, 800) + 2 * padding, maxWidth);
  const left = "left" in place ? s(place.left) : s(place.centerX) - width / 2;
  const baseline = scaledBaseline(s(slot.baseline), y + height / 2, k);
  return (
    `<rect x="${num(left)}" y="${num(y)}" width="${num(width)}" height="${num(height)}" rx="${num(height / 2)}" fill="${colors.fill}"/>` +
    centred(left + width / 2, baseline, size * k, 800, colors.text, "rtl", esc(label))
  );
}

/** The phones on one line, left to right, split by orange bars, the phone icon on their right. */
function phonesRow(phones: string[], rows: ReturnType<typeof bandRows>, measure: TextMeasure): string {
  if (phones.length === 0) return "";
  const p = FRONT_SLOTS.phones;
  const size = s(p.size);
  const widths = phones.map((t) => measure(t, size, 700));
  const bar = measure("|", size, 400);
  const natural =
    widths.reduce((a, b) => a + b, 0) + (phones.length - 1) * (bar + 2 * s(p.barMargin)) + s(p.gap) + s(p.icon);
  const k = fit(natural, s(FRONT_SLOTS.bandMaxWidth));
  const centerY = s(rows.phonesCenterY);
  const baseline = num(scaledBaseline(s(rows.phonesBaseline), centerY, k));
  const text = (x: number, body: string, weight: number, fill: string) =>
    `<text x="${num(x)}" y="${baseline}" font-size="${num(size * k)}" font-weight="${weight}" ${fill} ` +
    `direction="ltr" text-anchor="start">${body}</text>`;

  let x = CARD_W / 2 - (natural * k) / 2;
  let out = "";
  phones.forEach((phone, i) => {
    out += text(x, esc(phone), 700, `fill="${CREAM}"`);
    x += widths[i] * k;
    if (i < phones.length - 1) {
      x += s(p.barMargin) * k;
      out += text(x, "|", 400, `fill="${ORANGE}" fill-opacity=".8"`);
      x += (bar + s(p.barMargin)) * k;
    }
  });
  x += s(p.gap) * k;
  const iconSize = s(p.icon) * k;
  return out + icon(ICONS.phone, x, centerY - iconSize / 2, iconSize, ORANGE);
}

/** The address set on the card: its lines (one or two) and their size, in SVG units. */
export type AddressPlan = { lines: string[]; size: number };

/**
 * How the address fits the band beside its pin: one line at 10.5 px, shrunk as needed down
 * to 8 px; failing that, two lines (split at the space that balances them best) at up to
 * 9 px, down to 8. Throws `AddressTooLongError` when even that won't fit.
 */
export function planAddress(address: string, measure: TextMeasure): AddressPlan {
  const a = FRONT_SLOTS.address;
  const room = s(FRONT_SLOTS.bandMaxWidth) - s(a.gap) - s(a.icon);
  const one = s(a.size) * fit(measure(address, s(a.size), 600), room);
  if (one >= s(a.minSize) - 1e-9) return { lines: [address], size: one };

  const words = address.split(" ");
  let best: { lines: string[]; width: number } | null = null;
  for (let i = 1; i < words.length; i++) {
    const lines = [words.slice(0, i).join(" "), words.slice(i).join(" ")];
    const width = Math.max(...lines.map((l) => measure(l, s(a.twoLineSize), 600)));
    if (!best || width < best.width) best = { lines, width };
  }
  const two = best ? s(a.twoLineSize) * fit(best.width, room) : 0;
  if (!best || two < s(a.minSize) - 1e-9) throw new AddressTooLongError();
  return { lines: best.lines, size: two };
}

/** The address under the phones, each line centred, the pin on the right of the block. */
function addressRow(plan: AddressPlan, rows: ReturnType<typeof bandRows>, measure: TextMeasure): string {
  const a = FRONT_SLOTS.address;
  const widest = Math.max(...plan.lines.map((l) => measure(l, plan.size, 600)));
  const left = CARD_W / 2 - (widest + s(a.gap) + s(a.icon)) / 2;
  const baselines = rows.addressBaselines.map(s);
  // Each line's middle, as the mockup's line box has it: 0.3585 em above the baseline.
  const middle = (baselines[0] + baselines[baselines.length - 1]) / 2 - 0.3585 * plan.size;
  const iconSize = s(a.icon);
  return (
    plan.lines
      .map((line, i) => centred(left + widest / 2, baselines[i], plan.size, 600, CREAM, "rtl", esc(line)))
      .join("") + icon(ICONS.pin, left + widest + s(a.gap), middle - iconSize / 2, iconSize, ORANGE)
  );
}

/**
 * The front, the same on every card of a branch (each card's bars and ID go on top): the
 * orange gradient with the faint falcon, the emblem, the wordmark, «فرع …», «هيوصلك لحلمك»,
 * the white strip, and the espresso band with every phone (at most four, as given) and the
 * address. Throws `AddressTooLongError` when the address can't fit (`planAddress`).
 */
export function frontStaticSvg(b: {
  branchName: string;
  phones: string[];
  address: string;
  text: CardArtworkText;
  assets: CardAssets;
}): string {
  const f = FRONT_SLOTS;
  const { measure } = b.assets;
  const defs =
    linear("bg", 140, CARD_W, CARD_H, [
      [0, "#FFAA3D"],
      [0.45, ORANGE],
      [1, "#E8770D"],
    ]) +
    shadow("emblemShadow", 8, 14, 0.35, `x="-20%" y="-20%" width="140%" height="160%"`) +
    shadow("stripShadow", 6, 14, 0.25, `x="-10%" y="-40%" width="120%" height="190%"`);

  const slogan = f.slogan;
  const sloganK = fit(measure(b.text.slogan, s(slogan.size), 800), s(slogan.maxWidth));
  const { strip, band } = f;
  const phones = b.phones.slice(0, 4).map(cardPhone);
  const address = b.address.replace(/\s+/g, " ").trim();
  const plan = address ? planAddress(address, measure) : null;
  const rows = bandRows(plan?.lines.length === 2 ? 2 : 1, (plan?.size ?? s(f.address.size)) / U);

  const body =
    bleedRect("url(#bg)") +
    image(b.assets.emblemMono, s(f.watermark.x), s(f.watermark.y), s(f.watermark.width), EMBLEM_MONO_RATIO, ` opacity="${f.watermark.opacity}"`) +
    image(b.assets.emblem, s(f.emblem.x), s(f.emblem.y), s(f.emblem.width), EMBLEM_RATIO, ` filter="url(#emblemShadow)"`) +
    image(b.assets.wordmarkOnOrange, s(f.wordmark.x), s(f.wordmark.y), s(f.wordmark.width), WORDMARK_RATIO) +
    pill(branchLine(b.text, b.branchName), f.branchPill, { centerX: f.branchPill.centerX }, { fill: ESPRESSO, text: LIGHT_ORANGE }, measure) +
    centred(
      s(slogan.centerX),
      scaledBaseline(s(slogan.baseline), s(slogan.centerY), sloganK),
      s(slogan.size) * sloganK,
      800,
      ESPRESSO,
      "rtl",
      esc(b.text.slogan),
    ) +
    `<rect x="${s(strip.x)}" y="${s(strip.y)}" width="${s(strip.width)}" height="${s(strip.height)}" rx="${s(strip.radius)}" ` +
    `fill="#FFFFFF" filter="url(#stripShadow)"/>` +
    `<rect x="${-BLEED}" y="${s(band.y)}" width="${num(PAGE_W)}" height="${num(s(band.height) + BLEED)}" fill="${ESPRESSO}"/>` +
    phonesRow(phones, rows, measure) +
    (plan ? addressRow(plan, rows, measure) : "");

  return svgDocument(defs, b.assets.fontCss, body);
}

/** «ادخل حسابك» with the sign-in icon on its right, centred under the first plate. */
function loginLabel(label: string, measure: TextMeasure): string {
  const l = BACK_SLOTS.loginLabel;
  const size = s(l.size);
  const width = measure(label, size, 800);
  const k = fit(width + s(l.gap) + s(l.icon), s(BACK_SLOTS.plate.size));
  const left = s(l.centerX) - ((width + s(l.gap) + s(l.icon)) * k) / 2;
  const centerY = s(l.centerY);
  const iconSize = s(l.icon) * k;
  return (
    centred(left + (width * k) / 2, scaledBaseline(s(l.baseline), centerY, k), size * k, 800, LIGHT_ORANGE, "rtl", esc(label)) +
    icon(ICONS.login, left + (width + s(l.gap)) * k, centerY - iconSize / 2, iconSize, LIGHT_ORANGE)
  );
}

/** «تابعنا» with Facebook, TikTok and WhatsApp circles on its left (WhatsApp nearest), under the second plate. */
function followLabel(label: string, measure: TextMeasure): string {
  const l = BACK_SLOTS.followLabel;
  const size = s(l.size);
  const width = measure(label, size, 800);
  const circles = 3 * s(l.circle) + 2 * s(l.circleGap);
  const k = fit(circles + s(l.gap) + width, s(BACK_SLOTS.plate.size));
  const left = s(l.centerX) - ((circles + s(l.gap) + width) * k) / 2;
  const centerY = s(l.centerY);
  const r = (s(l.circle) * k) / 2;
  const iconSize = s(l.icon) * k;
  const brands: [string, string][] = [
    [ICONS.facebook, "#1877F2"],
    [ICONS.tiktok, "#111111"],
    [ICONS.whatsapp, "#25D366"],
  ];
  const marks = brands
    .map(([d, color], i) => {
      const cx = left + r + i * (2 * r + s(l.circleGap) * k);
      // TikTok's black circle has a 1 px grey ring, as the mockup's box-shadow.
      const ring = color === "#111111" ? `<circle cx="${num(cx)}" cy="${num(centerY)}" r="${num(r + k)}" fill="#555555"/>` : "";
      return (
        ring +
        `<circle cx="${num(cx)}" cy="${num(centerY)}" r="${num(r)}" fill="${color}"/>` +
        icon(d, cx - iconSize / 2, centerY - iconSize / 2, iconSize, "#FFFFFF")
      );
    })
    .join("");
  return (
    marks +
    centred(left + (circles + s(l.gap) + width / 2) * k, scaledBaseline(s(l.baseline), centerY, k), size * k, 800, LIGHT_ORANGE, "rtl", esc(label))
  );
}

/**
 * The back's static layer, one per branch: the espresso ground with the orange stripe and a
 * faint falcon, the wordmark, «فرع …», the two white plates (the PDF draws the QRs in them)
 * with their labels, and «الكارت شخصي … لو لقيته كلّمنا: <phone>» along the bottom.
 */
export function backStaticSvg(b: { branchName: string; phone: string; text: CardArtworkText; assets: CardAssets }): string {
  const { watermark, stripe, wordmark, chip, plates, plate, notes } = BACK_SLOTS;
  const { measure } = b.assets;
  const defs =
    radial("bg", 0, CARD_H, 0.9 * CARD_W, 1.2 * CARD_H, [
      [0, "#3A1A0C"],
      [0.6, ESPRESSO],
    ]) +
    `<linearGradient id="stripe" gradientUnits="userSpaceOnUse" x1="0" y1="0" x2="0" y2="${num(CARD_H)}">` +
    `${stopsOf([
      [0, LIGHT_ORANGE],
      [0.5, ORANGE],
      [1, "#E9780E"],
    ])}</linearGradient>`;

  const watermarkW = s(watermark.width);
  const [before, after = ""] = b.text.ifFound.split("{phone}");
  const phone = cardPhone(b.phone);
  const lead = `${b.text.personal} ${before}`;
  const notesK = fit(
    measure(lead + after, s(notes.size), 600) + measure(phone, s(notes.phoneSize), 700),
    s(notes.maxWidth),
  );

  const body =
    bleedRect("url(#bg)") +
    image(
      b.assets.emblemMono,
      s(watermark.x),
      CARD_H - s(watermark.bottom) - watermarkW * EMBLEM_MONO_RATIO,
      watermarkW,
      EMBLEM_MONO_RATIO,
      ` opacity="${watermark.opacity}"`,
    ) +
    `<rect x="${num(CARD_W - s(stripe.width))}" y="${-BLEED}" width="${num(s(stripe.width) + BLEED)}" height="${num(PAGE_H)}" fill="url(#stripe)"/>` +
    image(b.assets.wordmarkDark, s(wordmark.x), s(wordmark.y), s(wordmark.width), WORDMARK_RATIO) +
    pill(branchLine(b.text, b.branchName), chip, { left: chip.x }, { fill: ORANGE, text: ESPRESSO }, measure) +
    plates
      .map(
        (p) =>
          `<rect x="${s(p.x)}" y="${s(p.y)}" width="${s(plate.size)}" height="${s(plate.size)}" rx="${s(plate.radius)}" fill="#FFFFFF"/>`,
      )
      .join("") +
    loginLabel(b.text.login, measure) +
    followLabel(b.text.follow, measure) +
    `<g opacity=".92">` +
    centred(
      s(notes.centerX),
      s(notes.baseline),
      s(notes.size) * notesK,
      600,
      CREAM,
      "rtl",
      `${esc(lead)}<tspan fill="${LIGHT_ORANGE}" font-size="${num(s(notes.phoneSize) * notesK)}" font-weight="700">` +
        `${LRI}${esc(phone)}${PDI}</tspan>${esc(after)}`,
    ) +
    `</g>`;

  return svgDocument(defs, b.assets.fontCss, body);
}
