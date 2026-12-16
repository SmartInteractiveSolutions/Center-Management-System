import type { ReactNode } from "react";

// 80 mm thermal paper. The length is a fallback: `PrintReceipt` sets the slip's own just before
// printing (a length can't be combined with `auto`). The body keeps to the 72 mm the printer can
// reach, black on white whatever the device's theme.
const PRINT_CSS = `
@page { size: 80mm 297mm; margin: 0; }
@media print {
  html, body { background: #fff !important; color: #000 !important; height: auto !important; min-height: 0 !important; }
  body { display: block !important; width: 72mm; margin: 0 auto; }
}`;

/**
 * Pages made to be printed: no admin shell, only the root layout's fonts and direction. This
 * layout guards nothing; like the admin's, every page under it guards itself.
 */
export default function PrintLayout({ children }: { children: ReactNode }) {
  return (
    <>
      <style>{PRINT_CSS}</style>
      <main className="flex flex-1 flex-col gap-4 bg-white py-4 text-black print:block print:py-0">{children}</main>
    </>
  );
}
