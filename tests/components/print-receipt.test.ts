import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { fitPaper, pageCss } from "@/components/payments/PrintReceipt";

describe("the receipt's paper", () => {
  it("is 80 mm wide and as long as the slip, rounded up", () => {
    // 378 px at 96 px an inch is just over 100 mm.
    expect(pageCss(378)).toBe("@page { size: 80mm 102mm; margin: 0; }");
  });

  it("the rule is written last in the body, so it wins over the layout's, and is reused", () => {
    const body: { id: string; textContent: string }[] = [];
    let height = 378;
    const doc = {
      querySelector: () => ({ getBoundingClientRect: () => ({ height }) }),
      getElementById: (id: string) => body.find((e) => e.id === id) ?? null,
      createElement: () => ({ id: "", textContent: "" }),
      body: { append: (e: { id: string; textContent: string }) => void body.push(e) },
    } as unknown as Document;
    fitPaper(doc);
    height = 756;
    fitPaper(doc);
    expect(body).toHaveLength(1);
    expect(body[0].textContent).toBe(pageCss(756));
  });

  it("the layout's fallback is a valid page size (a length can't go with `auto`)", () => {
    const css = readFileSync("src/app/[lang]/(print)/layout.tsx", "utf8");
    expect(css).toContain("@page { size: 80mm 297mm; margin: 0; }");
    expect(css).not.toMatch(/size:[^;]*auto/);
  });
});
