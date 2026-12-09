"use client";

import { CornerDownLeft, Search } from "lucide-react";
import { useRouter } from "next/navigation";
import { Dialog } from "radix-ui";
import { useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import { localizePath } from "@/i18n/config";
import { useI18n } from "@/i18n/I18nProvider";
import { cn } from "@/lib/utils";
import { NamedIcon } from "./icons";
import { searchPages, type PageEntry } from "./page-search";

export interface SearchEntry extends PageEntry {
  icon: string;
}

/**
 * Jump to a page: the top bar's search trigger plus a dialog listing the sidebar's own
 * entries (so it never shows what the sidebar hides). Opens with Ctrl/⌘+K, matched by
 * `KeyboardEvent.code` so it works on any keyboard layout, Arabic included.
 */
export function PageSearch({
  entries,
  soonLabel,
}: {
  entries: readonly SearchEntry[];
  /** The "Soon" tag text (`nav.soon`). */
  soonLabel: string;
}) {
  const { locale, t } = useI18n();
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const listRef = useRef<HTMLUListElement>(null);
  const baseId = useId();
  const listId = `${baseId}-list`;
  const optionId = (i: number) => `${baseId}-option-${i}`;

  const results = searchPages(entries, query);
  const current = results.length === 0 ? -1 : Math.min(active, results.length - 1);

  // Every opening (trigger or shortcut) starts from an empty query.
  function changeOpen(next: boolean) {
    if (next) {
      setQuery("");
      setActive(0);
    }
    setOpen(next);
  }

  useEffect(() => {
    function onKeyDown(e: globalThis.KeyboardEvent) {
      if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.code === "KeyK") {
        e.preventDefault();
        setQuery("");
        setActive(0);
        setOpen(true);
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  // Keep the highlighted option visible when the list scrolls.
  useEffect(() => {
    if (current < 0) return;
    listRef.current
      ?.querySelector<HTMLElement>(`[data-index="${current}"]`)
      ?.scrollIntoView({ block: "nearest" });
  }, [current]);

  function go(entry: SearchEntry) {
    setOpen(false);
    router.push(localizePath(locale, entry.href));
  }

  function onInputKeyDown(e: KeyboardEvent<HTMLInputElement>) {
    if (results.length === 0) return;
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setActive((current + 1) % results.length);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setActive((current - 1 + results.length) % results.length);
    } else if (e.key === "Enter" && !e.nativeEvent.isComposing) {
      e.preventDefault();
      go(results[current]);
    }
  }

  return (
    <Dialog.Root open={open} onOpenChange={changeOpen}>
      {/* A Dialog.Trigger, so focus returns here when the dialog closes. */}
      <Dialog.Trigger
        aria-keyshortcuts="Control+K Meta+K"
        className="flex h-10 min-w-0 flex-1 items-center gap-2 rounded-xl border border-brown-800/10 bg-cream/70 px-3 text-sm text-brown-500 transition-colors outline-none hover:border-brown-800/20 hover:bg-brand-50 focus-visible:ring-3 focus-visible:ring-ring/60 sm:max-w-sm dark:border-border dark:bg-white/5 dark:text-muted-foreground dark:hover:bg-white/10"
      >
        <Search aria-hidden className="size-4 shrink-0" />
        <span className="min-w-0 flex-1 truncate text-start">{t.search.placeholder}</span>
        <kbd
          dir="ltr"
          className="hidden shrink-0 rounded-md border border-brown-800/15 bg-white px-1.5 py-0.5 font-sans text-[0.7rem] font-semibold text-brown-500 sm:inline-block dark:border-white/10 dark:bg-white/10 dark:text-muted-foreground"
        >
          {t.search.shortcut}
        </kbd>
      </Dialog.Trigger>

      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-espresso/40 backdrop-blur-[2px] duration-150 data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:animate-in data-[state=open]:fade-in-0 motion-reduce:animate-none" />
        <Dialog.Content
          aria-describedby={undefined}
          className="fixed inset-x-4 top-[12vh] z-50 mx-auto flex max-h-[70vh] max-w-lg flex-col overflow-hidden rounded-2xl bg-white text-espresso shadow-2xl ring-1 shadow-espresso/25 ring-brown-800/10 duration-150 outline-none data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=closed]:zoom-out-95 data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=open]:zoom-in-95 motion-reduce:animate-none dark:bg-popover dark:text-popover-foreground dark:ring-white/10"
        >
          <Dialog.Title className="sr-only">{t.search.title}</Dialog.Title>
          <div className="flex items-center gap-3 border-b border-brown-800/10 px-4 dark:border-border">
            <Search
              aria-hidden
              className="size-5 shrink-0 text-brown-500 dark:text-muted-foreground"
            />
            <input
              type="text"
              role="combobox"
              // Expanded only while the list shows results; with none it is hidden and
              // "no results" shows. The list element always exists, so it stays controlled.
              aria-expanded={results.length > 0}
              aria-controls={listId}
              aria-autocomplete="list"
              aria-activedescendant={current >= 0 ? optionId(current) : undefined}
              aria-label={t.search.inputLabel}
              placeholder={t.search.placeholder}
              autoComplete="off"
              spellCheck={false}
              value={query}
              onChange={(e) => {
                setQuery(e.target.value);
                setActive(0);
              }}
              onKeyDown={onInputKeyDown}
              className="h-14 min-w-0 flex-1 bg-transparent text-base text-espresso outline-none placeholder:text-brown-500 dark:text-foreground dark:placeholder:text-muted-foreground"
            />
          </div>

          <ul
            ref={listRef}
            id={listId}
            role="listbox"
            aria-label={t.search.results}
            className={cn(
              "overflow-y-auto overscroll-contain p-2",
              results.length === 0 && "hidden",
            )}
          >
            {results.map((entry, i) => {
              const selected = i === current;
              return (
                <li
                  key={entry.key}
                  id={optionId(i)}
                  data-index={i}
                  role="option"
                  aria-selected={selected}
                  onClick={() => go(entry)}
                  onMouseMove={() => {
                    if (!selected) setActive(i);
                  }}
                  className={cn(
                    "flex cursor-pointer items-center gap-3 rounded-xl px-3 py-2.5 text-sm font-semibold",
                    selected
                      ? "bg-brand-50 text-espresso dark:bg-white/10 dark:text-foreground"
                      : "text-espresso/80 dark:text-foreground/80",
                  )}
                >
                  <NamedIcon
                    name={entry.icon}
                    aria-hidden
                    className="size-[1.125rem] shrink-0 text-brown-500 dark:text-brand-300/85"
                  />
                  <span className="min-w-0 flex-1 truncate">{entry.label}</span>
                  {entry.soon ? (
                    <span className="shrink-0 rounded-full bg-brand-100 px-2 py-0.5 text-[0.7rem] leading-none font-bold text-brown-800 dark:bg-white/10 dark:text-brand-200">
                      {soonLabel}
                    </span>
                  ) : null}
                  <CornerDownLeft
                    aria-hidden
                    className={cn(
                      "size-4 shrink-0 text-brown-500 dark:text-muted-foreground",
                      !selected && "invisible",
                    )}
                  />
                </li>
              );
            })}
          </ul>

          {results.length === 0 ? (
            <p
              role="status"
              className="px-4 py-10 text-center text-sm font-semibold text-brown-500 dark:text-muted-foreground"
            >
              {t.search.empty}
            </p>
          ) : null}

          <p className="border-t border-brown-800/10 px-4 py-2.5 text-xs text-brown-500 dark:border-border dark:text-muted-foreground">
            {t.search.hint}
          </p>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
