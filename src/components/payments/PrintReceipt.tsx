"use client";

import { useEffect, useRef } from "react";

const PAPER_ID = "receipt-paper";

/**
 * The page rule for a slip `px` CSS pixels high: 80 mm wide and just longer than the slip, with
 * 1 mm to spare so rounding never adds a second sheet. Never wider than long, which a printer
 * would take for a landscape page.
 */
export function pageCss(px: number): string {
  const mm = Math.max(80, Math.ceil((px * 25.4) / 96) + 1);
  return `@page { size: 80mm ${mm}mm; margin: 0; }`;
}

/** Cuts the paper to the slip. The rule goes last in the body, so it wins over the layout's. */
export function fitPaper(doc: Document): void {
  const slip = doc.querySelector("article");
  if (!slip) return;
  let style = doc.getElementById(PAPER_ID);
  if (!style) {
    style = doc.createElement("style");
    style.id = PAPER_ID;
    doc.body.append(style);
  }
  style.textContent = pageCss(slip.getBoundingClientRect().height);
}

function print() {
  fitPaper(document);
  window.print();
}

/**
 * The receipt page's print control, never printed itself. `auto` (`?print=1`) opens the print
 * dialog once after mounting; otherwise it is a button. Its text comes in as a prop: the page
 * sits outside the admin's dictionary provider.
 */
export function PrintReceipt({ label, auto }: { label: string; auto: boolean }) {
  const printed = useRef(false);
  // The browser's own print command (Ctrl+P) gets the same paper. The rule goes with the page.
  useEffect(() => {
    const fit = () => fitPaper(document);
    window.addEventListener("beforeprint", fit);
    return () => {
      window.removeEventListener("beforeprint", fit);
      document.getElementById(PAPER_ID)?.remove();
    };
  }, []);
  useEffect(() => {
    if (!auto || printed.current) return;
    printed.current = true;
    // The slip's height is only right once its fonts are in.
    void document.fonts.ready.then(print);
  }, [auto]);
  if (auto) return null;
  return (
    <button
      type="button"
      onClick={print}
      className="mx-auto rounded-lg border border-black px-4 py-2 font-bold text-black outline-none hover:bg-black/5 focus-visible:ring-3 focus-visible:ring-black/40 print:hidden"
    >
      {label}
    </button>
  );
}
