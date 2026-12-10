import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import ar from "@/i18n/dictionaries/ar.json";
import { backStaticSvg, cardPhone, frontSvg, type CardAssets } from "@/lib/cards/artwork";

const assets: CardAssets = {
  emblem: "data:image/svg+xml;base64,RU1CTEVN",
  wordmarkDark: "data:image/svg+xml;base64,REFSSw==",
  wordmarkLight: "data:image/svg+xml;base64,TElHSFQ=",
  fontCss: "@font-face{font-family:CardFont;src:url(data:font/woff2;base64,AAAA)}",
};
const text = ar.cardArtwork;
const LRI = String.fromCharCode(0x2066);
const FSI = String.fromCharCode(0x2068);
const PDI = String.fromCharCode(0x2069);

describe("cardPhone", () => {
  it("groups an Egyptian mobile 3-4-4 and leaves other numbers as they are", () => {
    expect(cardPhone("01012345678")).toBe("010 1234 5678");
    expect(cardPhone("0223456789")).toBe("0223456789");
  });
});

describe("frontSvg", () => {
  const svg = frontSvg({ branchName: "سيوف & <ب>", text, assets });

  it("is a bleed-sized SVG at 5 units per mm", () => {
    expect(svg.startsWith("<svg")).toBe(true);
    expect(svg).toContain('viewBox="0 0 448 290"');
    expect(svg.trim().endsWith("</svg>")).toBe(true);
  });

  it("sets the Arabic card label and the branch as text, escaped and direction-isolated", () => {
    expect(svg).toContain(text.studentCard);
    expect(svg).toContain(text.branch.replace("{branch}", `${FSI}سيوف &amp; &lt;ب&gt;${PDI}`));
    expect(svg).not.toContain("<ب>");
  });

  it("carries its images and font inline, so a canvas can draw it", () => {
    expect(svg).toContain(assets.emblem);
    expect(svg).toContain(assets.wordmarkDark);
    expect(svg).toContain(assets.fontCss);
    expect(svg).not.toMatch(/href="(?!data:|#)/);
  });
});

describe("backStaticSvg", () => {
  const svg = backStaticSvg({ branchName: "ميامي", phone: "01012345678", text, assets });

  it("has the A2 lines, with the phone grouped and isolated left-to-right", () => {
    for (const line of [text.pointCamera, text.personal, text.studentCard]) expect(svg).toContain(line);
    expect(svg).toContain(text.branch.replace("{branch}", `${FSI}ميامي${PDI}`));
    const [before] = text.ifFound.split("{phone}");
    expect(svg).toContain(before);
    expect(svg).toContain(`${LRI}010 1234 5678${PDI}`);
  });

  it("uses the light wordmark and leaves the codes to the PDF", () => {
    expect(svg).toContain(assets.wordmarkLight);
    expect(svg).not.toContain(assets.wordmarkDark);
    expect(svg).not.toContain("M-0");
  });
});

describe("the card wordmarks", () => {
  for (const tone of ["dark", "light"]) {
    it(`${tone}: the name only, without the branch tagline`, () => {
      const file = readFileSync(join(process.cwd(), `public/brand/card/saqr-wordmark-nobranch-${tone}.svg`), "utf8");
      expect(file.match(/<path /g)).toHaveLength(3);
      // The tagline «فرع ميامي» was the one path in #FFC04D (dark) or #8E4A22 (light).
      expect(file).not.toMatch(/#FFC04D|#8E4A22/i);
      expect(file).toContain('viewBox="0 0 1422 240"');
    });
  }
});
