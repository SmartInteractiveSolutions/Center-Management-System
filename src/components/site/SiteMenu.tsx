"use client";

import { Menu, X } from "lucide-react";
import { usePathname } from "next/navigation";
import { useEffect, useRef, type MouseEvent, type ReactNode } from "react";

/**
 * The phone menu (below `md`): a `<details>` disclosure, so it opens without JavaScript.
 * With it, the menu also closes on a link click, on Escape, on a click outside it and
 * whenever the page changes.
 */
export function SiteMenu({ label, children }: { label: string; children: ReactNode }) {
  const ref = useRef<HTMLDetailsElement>(null);
  const pathname = usePathname();

  useEffect(() => {
    if (ref.current) ref.current.open = false;
  }, [pathname]);

  useEffect(() => {
    const close = () => {
      if (ref.current) ref.current.open = false;
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || !ref.current?.open) return;
      close();
      ref.current.querySelector("summary")?.focus();
    };
    const onPointer = (e: PointerEvent) => {
      if (ref.current?.open && e.target instanceof Node && !ref.current.contains(e.target)) close();
    };
    document.addEventListener("keydown", onKey);
    document.addEventListener("pointerdown", onPointer);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("pointerdown", onPointer);
    };
  }, []);

  // A link to the page already shown doesn't change the pathname; close anyway.
  function closeOnLink(e: MouseEvent<HTMLDivElement>) {
    if (ref.current && e.target instanceof Element && e.target.closest("a[href]")) {
      ref.current.open = false;
    }
  }

  return (
    <details ref={ref} className="group md:hidden">
      <summary
        aria-label={label}
        className="inline-flex size-10 cursor-pointer list-none items-center justify-center rounded-xl text-brown-800 transition-colors outline-none hover:bg-brand-500/10 focus-visible:ring-3 focus-visible:ring-ring/60 dark:text-cream dark:hover:bg-white/10 [&::-webkit-details-marker]:hidden"
      >
        <Menu aria-hidden className="size-5 group-open:hidden" />
        <X aria-hidden className="hidden size-5 group-open:block" />
      </summary>
      <div
        onClick={closeOnLink}
        className="absolute inset-x-0 top-full border-b border-brown-500/15 bg-cream px-5 pt-3 pb-6 shadow-[0_24px_40px_-24px_rgba(74,35,18,.35)] dark:border-cream/10 dark:bg-espresso dark:shadow-[0_24px_40px_-24px_rgba(0,0,0,.8)]"
      >
        {children}
      </div>
    </details>
  );
}
