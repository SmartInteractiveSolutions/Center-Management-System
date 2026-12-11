import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { PDFDocument } from "pdf-lib";
import { describe, expect, it } from "vitest";
import ar from "@/i18n/dictionaries/ar.json";
import en from "@/i18n/dictionaries/en.json";
import {
  AddressTooLongError,
  backStaticSvg,
  cardPhone,
  frontStaticSvg,
  planAddress,
  type CardAssets,
} from "@/lib/cards/artwork";
import { buildBackPdf, buildFrontPdf } from "@/lib/cards/build-pdf";
import { BACK_SLOTS, FRONT_SLOTS, cardToPagePt, qrPlacement } from "@/lib/cards/layout";
import { qrModules } from "@/lib/cards/codes";
import { bounds, contentOf, decodeBars, decodeQr, fillGroups } from "../../helpers/pdf-codes";
import { tinyPng } from "../../helpers/png";

/** A stand-in for the browser's text measure: half an em a character. */
const measure = (text: string, size: number) => text.length * size * 0.5;
const assets: CardAssets = {
  emblem: "data:image/svg+xml;base64,RU1CTEVN",
  emblemMono: "data:image/svg+xml;base64,TU9OTw==",
  wordmarkOnOrange: "data:image/svg+xml;base64,T1JBTkdF",
  wordmarkDark: "data:image/svg+xml;base64,REFSSw==",
  fontCss: "@font-face{font-family:CardFont;src:url(data:font/woff2;base64,AAAA)}",
  measure,
};
const text = ar.cardArtwork;
const LRI = String.fromCharCode(0x2066);
const FSI = String.fromCharCode(0x2068);
const PDI = String.fromCharCode(0x2069);
const idFont = new Uint8Array(readFileSync(join(process.cwd(), "public/fonts/Geist-Regular.ttf")));

const PHONES = ["01500808467", "01208843338", "035500161"];
const ADDRESS = "36 ش أبو العرب، ميامي، أمام الأكاديمية البحرية";
const LOGIN = "https://saqr.example/ar/login";
const LINKS = "https://saqr.example/ar/links";

/** A number in the SVG as the artwork writes it (5 units per mm). */
const u = (mm: number) => String(Math.round(mm * 5 * 1000) / 1000);

describe("the card's lines", () => {
  it("are exactly the Orange block's, in both languages, with the printed card always Arabic", () => {
    const keys = ["branch", "slogan", "login", "follow", "personal", "ifFound"];
    expect(Object.keys(ar.cardArtwork)).toEqual(keys);
    expect(Object.keys(en.cardArtwork)).toEqual(keys);
    expect(ar.cardArtwork).toEqual({
      branch: "فرع {branch}",
      slogan: "هيوصلك لحلمك",
      login: "ادخل حسابك",
      follow: "تابعنا",
      personal: "الكارت شخصي ولازم يكون معاك كل حصة.",
      ifFound: "لو لقيته كلّمنا: {phone}",
    });
  });
});

describe("cardPhone", () => {
  it("groups as the mockup: mobiles 4-3-4, Cairo 02 2-4-4, other 9-digit landlines 2-3-4", () => {
    expect(cardPhone("01500808467")).toBe("0150 080 8467");
    expect(cardPhone("01012345678")).toBe("0101 234 5678");
    expect(cardPhone("035500161")).toBe("03 550 0161");
    expect(cardPhone("045123456")).toBe("04 512 3456");
    expect(cardPhone("0223456789")).toBe("02 2345 6789");
  });

  it("reads +20, 0020 and 20 numbers in their local form first", () => {
    expect(cardPhone("201001234567")).toBe("0100 123 4567");
    expect(cardPhone("00201001234567")).toBe("0100 123 4567");
    expect(cardPhone("2035500161")).toBe("03 550 0161");
    expect(cardPhone("20223456789")).toBe("02 2345 6789");
  });

  it("leaves anything else as its digits", () => {
    for (const digits of ["0402345678", "12345678", "021234567", "0123456789012", "441632960961"]) {
      expect(cardPhone(digits)).toBe(digits);
    }
  });
});

describe("frontStaticSvg", () => {
  const svg = frontStaticSvg({ branchName: "ميامي", phones: PHONES, address: ADDRESS, text, assets });

  it("the front svg holds the slogan, the branch pill, the barcode and every branch phone but no QR and no «كارت الطالب»", async () => {
    expect(svg).toContain('viewBox="0 0 448 290"');
    expect(svg).toContain(text.slogan);
    // The pill: espresso, with «فرع ميامي» in the light orange.
    expect(svg).toContain(text.branch.replace("{branch}", `${FSI}ميامي${PDI}`));
    expect(svg).toMatch(/<rect [^>]*fill="#1B0F08"[^>]*\/>(?:(?!<rect).)*fill="#FFC04D"/);
    // The white strip the bars and the ID are drawn in.
    const { strip } = FRONT_SLOTS;
    expect(svg).toContain(
      `<rect x="${u(strip.x)}" y="${u(strip.y)}" width="${u(strip.width)}" height="${u(strip.height)}" rx="${u(strip.radius)}" fill="#FFFFFF"`,
    );
    for (const phone of ["0150 080 8467", "0120 884 3338", "03 550 0161"]) expect(svg).toContain(`>${phone}<`);
    expect(svg).toContain(ADDRESS);
    expect(svg).not.toContain("كارت الطالب");
    expect(svg).not.toContain("M-0");

    // The per-card side: the bars in the strip scan back to the ID, and nothing else is a code.
    const doc = await PDFDocument.load(await buildFrontPdf({ codes: ["M-000123"], staticFrontPng: tinyPng(), idFont }));
    const page = doc.getPage(0);
    const groups = fillGroups(page);
    expect(groups).toHaveLength(1);
    expect(new Set(groups[0].map(([, , , h]) => h.toFixed(3))).size).toBe(1); // bars only, all one height
    expect(decodeBars(page, groups[0])).toBe("M-000123");
    expect(contentOf(page)).toMatch(/ Tj\b|TJ\b/); // the ID
  });

  it("isolates and escapes the branch name, and carries every image and the font inline", () => {
    const odd = frontStaticSvg({ branchName: "سيوف & <ب>", phones: PHONES, address: "a < b", text, assets });
    expect(odd).toContain(text.branch.replace("{branch}", `${FSI}سيوف &amp; &lt;ب&gt;${PDI}`));
    expect(odd).not.toContain("<ب>");
    expect(odd).toContain("a &lt; b");
    for (const image of [assets.emblem, assets.emblemMono, assets.wordmarkOnOrange, assets.fontCss]) {
      expect(svg).toContain(image);
    }
    expect(svg).not.toContain(assets.wordmarkDark);
    expect(svg).not.toMatch(/href="(?!data:|#)/);
    // The orange gradient and the faint watermark.
    for (const stop of ["#FFAA3D", "#F7941D", "#E8770D"]) expect(svg).toContain(`stop-color="${stop}"`);
    const mono = svg.indexOf(`<image href="${assets.emblemMono}"`);
    expect(svg.slice(mono, svg.indexOf("/>", mono))).toContain('opacity="0.16"');
  });

  it("joins the phones with orange bars, at most four, and shrinks a long line to fit the band", () => {
    const four = frontStaticSvg({ branchName: "ميامي", phones: [...PHONES, "035480054"], address: ADDRESS, text, assets });
    expect(four.match(/>\|</g)).toHaveLength(3);
    const sizes = (doc: string) => [...doc.matchAll(/font-size="([\d.]+)"[^>]*direction="ltr"/g)].map((m) => Number(m[1]));
    expect(Math.max(...sizes(four))).toBeLessThanOrEqual(12);
    const long = frontStaticSvg({
      branchName: "ميامي",
      phones: ["012345678901234", "012345678901234", "012345678901234", "012345678901234"],
      address: ADDRESS,
      text,
      assets,
    });
    expect(Math.max(...sizes(long))).toBeLessThan(12);
  });

  it("keeps the slogan's middle on its line when a long slogan shrinks", () => {
    const baseline = (doc: string, line: string) =>
      Number(new RegExp(`<text [^>]*y="([\\d.]+)"[^>]*>${line}</text>`).exec(doc)![1]);
    const { slogan } = FRONT_SLOTS;
    expect(baseline(svg, text.slogan)).toBeCloseTo(slogan.baseline * 5, 3);
    const longText = { ...text, slogan: text.slogan.repeat(3) };
    const shrunk = frontStaticSvg({ branchName: "ميامي", phones: PHONES, address: ADDRESS, text: longText, assets });
    const y = baseline(shrunk, longText.slogan);
    expect(y).toBeLessThan(slogan.baseline * 5);
    expect(y).toBeGreaterThan(slogan.centerY * 5);
  });
});

describe("planAddress", () => {
  // The stand-in measure: half an em a character, so 388 − 6 − 11 = 371 px of room.
  const chars = (n: number) => "ع".repeat(n);

  it("is one line at 10.5 px when it fits, shrunk down to 8 px when not", () => {
    expect(planAddress(chars(60), measure)).toEqual({ lines: [chars(60)], size: 10.5 });
    const shrunk = planAddress(chars(80), measure);
    expect(shrunk.lines).toHaveLength(1);
    expect(shrunk.size).toBeCloseTo(371 / 40, 6); // 9.275 px
    expect(planAddress(chars(92), measure).size).toBeCloseTo(371 / 46, 6); // just over 8
  });

  it("below 8 px, two balanced lines split at a space, at up to 9 px", () => {
    const words = Array.from({ length: 12 }, (_, i) => chars(i % 2 ? 7 : 8)).join(" ");
    const plan = planAddress(words, measure);
    expect(plan.lines).toHaveLength(2);
    expect(plan.lines.join(" ")).toBe(words);
    expect(Math.abs(plan.lines[0].length - plan.lines[1].length)).toBeLessThanOrEqual(9);
    expect(plan.size).toBe(9);
    const svg = frontStaticSvg({ branchName: "ميامي", phones: PHONES, address: words, text, assets });
    for (const line of plan.lines) expect(svg).toContain(`>${line}</text>`);
  });

  it("refuses an address that won't fit two lines at 8 px, or one long word", () => {
    const words = Array.from({ length: 30 }, () => chars(8)).join(" ");
    expect(() => planAddress(words, measure)).toThrow(AddressTooLongError);
    expect(() => planAddress(chars(100), measure)).toThrow(AddressTooLongError);
    expect(() => frontStaticSvg({ branchName: "ميامي", phones: PHONES, address: words, text, assets })).toThrow(
      AddressTooLongError,
    );
  });
});

describe("backStaticSvg", () => {
  const svg = backStaticSvg({ branchName: "ميامي", phone: "01500808467", text, assets });

  it("the back svg holds two QRs encoding loginUrl and linksUrl and the first phone, and no ID", async () => {
    // The artwork: the two white plates, their labels, the lost-card line with the phone.
    const { plates, plate } = BACK_SLOTS;
    for (const p of plates) {
      expect(svg).toContain(
        `<rect x="${u(p.x)}" y="${u(p.y)}" width="${u(plate.size)}" height="${u(plate.size)}" rx="${u(plate.radius)}" fill="#FFFFFF"`,
      );
    }
    for (const line of [text.login, text.follow, text.personal, text.ifFound.split("{phone}")[0]]) expect(svg).toContain(line);
    expect(svg).toContain(`${LRI}0150 080 8467${PDI}`);
    expect(svg).toContain(text.branch.replace("{branch}", `${FSI}ميامي${PDI}`));
    expect(svg).not.toContain("M-0");

    // The codes: each plate's QR scans to its URL, with four modules of white inside the plate.
    const doc = await PDFDocument.load(await buildBackPdf({ staticBackPng: tinyPng(), loginUrl: LOGIN, linksUrl: LINKS }));
    const page = doc.getPage(0);
    const groups = fillGroups(page);
    expect(groups).toHaveLength(2);
    expect(groups.map((g) => decodeQr(page, g))).toEqual([LOGIN, LINKS]);
    expect(contentOf(page)).not.toMatch(/ Tj\b|TJ\b/); // no ID on the back
    groups.forEach((group, i) => {
      const box = bounds(group);
      const corner = cardToPagePt(plates[i].x, plates[i].y + plate.size);
      const side = plate.size * (72 / 25.4);
      const unit = qrPlacement(i as 0 | 1, qrModules(i === 0 ? LOGIN : LINKS).length).module * (72 / 25.4);
      for (const margin of [box.left - corner.x, corner.x + side - box.right, box.bottom - corner.y, corner.y + side - box.top]) {
        expect(margin / unit).toBeGreaterThanOrEqual(4 - 1e-6);
      }
    });
  });

  it("uses the dark wordmark, the faint watermark, the orange stripe and the WhatsApp, TikTok and Facebook circles", () => {
    expect(svg).toContain(assets.wordmarkDark);
    expect(svg).toContain(assets.emblemMono);
    expect(svg).not.toContain(assets.wordmarkOnOrange);
    expect(svg).not.toContain(assets.emblem);
    for (const color of ["#25D366", "#111111", "#1877F2", "#FFC04D", "#E9780E"]) expect(svg).toContain(color);
  });
});

describe("the card artwork files", () => {
  for (const name of ["on-orange", "dark"]) {
    it(`the ${name} wordmark: the name only, without the branch tagline`, () => {
      const file = readFileSync(join(process.cwd(), `public/brand/card/saqr-wordmark-nobranch-${name}.svg`), "utf8");
      expect(file.match(/<path /g)).toHaveLength(3);
      // The tagline «فرع ميامي» was the one path in #FFC04D (dark) or #8E4A22 (light).
      expect(file).not.toMatch(/#FFC04D|#8E4A22/i);
      expect(file).toContain('viewBox="0 0 1422 240"');
    });
  }

  it("has the colour and white emblems, and no artwork nothing uses", () => {
    expect(readFileSync(join(process.cwd(), "public/brand/card/saqr-emblem.svg"), "utf8")).toContain('viewBox="0 0 953 671"');
    expect(readFileSync(join(process.cwd(), "public/brand/card/saqr-emblem-mono-white.svg"), "utf8")).toContain(
      'viewBox="0 0 947 667"',
    );
    expect(existsSync(join(process.cwd(), "public/brand/card/saqr-wordmark-nobranch-light.svg"))).toBe(false);
  });
});
