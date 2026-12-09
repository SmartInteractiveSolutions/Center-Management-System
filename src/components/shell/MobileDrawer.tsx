"use client";

import { Menu, X } from "lucide-react";
import { usePathname } from "next/navigation";
import { Dialog } from "radix-ui";
import { useEffect, useState, type MouseEvent, type ReactNode } from "react";
import { useI18n } from "@/i18n/I18nProvider";

/**
 * Below `lg`: the menu button and the sidebar as a sheet sliding in from inline-start.
 * Closes on Escape, on the overlay, on a link click, whenever the pathname changes and
 * when the window grows to `lg` (where the sidebar shows and the drawer is hidden).
 */
export function MobileDrawer({ children }: { children: ReactNode }) {
  const { t } = useI18n();
  const pathname = usePathname();
  const [open, setOpen] = useState(false);
  const [seenPath, setSeenPath] = useState(pathname);

  // Navigation happened (back button, a redirect...): close. Adjusting state during
  // render avoids a stale open frame on the new page.
  if (seenPath !== pathname) {
    setSeenPath(pathname);
    if (open) setOpen(false);
  }

  useEffect(() => {
    const wide = window.matchMedia("(min-width: 64rem)");
    const onChange = () => {
      if (wide.matches) setOpen(false);
    };
    wide.addEventListener("change", onChange);
    return () => wide.removeEventListener("change", onChange);
  }, []);

  // A link to the page already shown doesn't change the pathname; close anyway.
  function closeOnLink(e: MouseEvent<HTMLDivElement>) {
    if (e.target instanceof Element && e.target.closest("a[href]")) setOpen(false);
  }

  return (
    <Dialog.Root open={open} onOpenChange={setOpen}>
      <Dialog.Trigger
        aria-label={t.drawer.open}
        className="inline-flex size-10 shrink-0 items-center justify-center rounded-xl text-brown-800 transition-colors outline-none hover:bg-brand-50 focus-visible:ring-3 focus-visible:ring-ring/60 lg:hidden dark:text-foreground dark:hover:bg-white/10"
      >
        <Menu aria-hidden className="size-5" />
      </Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-espresso/50 backdrop-blur-[2px] duration-200 data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:animate-in data-[state=open]:fade-in-0 motion-reduce:animate-none lg:hidden" />
        <Dialog.Content
          aria-describedby={undefined}
          onClick={closeOnLink}
          className="fixed inset-y-0 start-0 z-50 flex w-72 max-w-[85vw] flex-col bg-white text-espresso shadow-2xl shadow-espresso/30 duration-200 ease-out outline-none data-[state=closed]:animate-out data-[state=closed]:slide-out-to-start data-[state=open]:animate-in data-[state=open]:slide-in-from-start motion-reduce:animate-none lg:hidden dark:bg-sidebar dark:text-sidebar-foreground"
        >
          <Dialog.Title className="sr-only">{t.drawer.title}</Dialog.Title>
          <Dialog.Close
            aria-label={t.drawer.close}
            className="absolute end-3 top-5 z-10 inline-flex size-9 items-center justify-center rounded-xl text-brown-800 transition-colors outline-none hover:bg-brand-50 focus-visible:ring-3 focus-visible:ring-ring/60 dark:text-sidebar-foreground dark:hover:bg-white/10"
          >
            <X aria-hidden className="size-5" />
          </Dialog.Close>
          {children}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
