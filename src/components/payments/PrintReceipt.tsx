"use client";

import { useEffect, useRef } from "react";

/**
 * The receipt page's print control, never printed itself. `auto` (`?print=1`) opens the print
 * dialog once after mounting; otherwise it is a button. Its text comes in as a prop: the page
 * sits outside the admin's dictionary provider.
 */
export function PrintReceipt({ label, auto }: { label: string; auto: boolean }) {
  const printed = useRef(false);
  useEffect(() => {
    if (!auto || printed.current) return;
    printed.current = true;
    window.print();
  }, [auto]);
  if (auto) return null;
  return (
    <button
      type="button"
      onClick={() => window.print()}
      className="mx-auto rounded-lg border border-black px-4 py-2 font-bold text-black outline-none hover:bg-black/5 focus-visible:ring-3 focus-visible:ring-black/40 print:hidden"
    >
      {label}
    </button>
  );
}
