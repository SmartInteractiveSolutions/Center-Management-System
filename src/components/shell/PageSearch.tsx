"use client";

import { CornerDownLeft, Search, UserRound } from "lucide-react";
import { useRouter } from "next/navigation";
import { Dialog } from "radix-ui";
import { Fragment, useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import { searchStudentsAction } from "@/app/[lang]/(admin)/admin/search-actions";
import { ScanField } from "@/components/scan/ScanField";
import { localizePath } from "@/i18n/config";
import { useI18n } from "@/i18n/I18nProvider";
import { localName } from "@/i18n/local-name";
import { parseScannedCode } from "@/lib/student-code";
import type { StudentSearchResult } from "@/server/students/search";
import { cn } from "@/lib/utils";
import { NamedIcon } from "./icons";
import { searchPages, type PageEntry } from "./page-search";
import { createSearchController, type CodeOutcome, type Found } from "./student-search-controller";

export interface SearchEntry extends PageEntry {
  icon: string;
}

/** One row of the list: a page or a student, in the order shown (pages first). */
type Option = { kind: "page"; entry: SearchEntry } | { kind: "student"; student: StudentSearchResult };

/**
 * Jump to a page, or with `canSearchStudents` to a student: the top bar's search trigger plus
 * a dialog listing the sidebar's own entries (so it never shows what the sidebar hides) and,
 * below them, matching students. Opens with Ctrl/⌘+K, matched by `KeyboardEvent.code` so it
 * works on any keyboard layout, Arabic included.
 */
export function PageSearch({
  entries,
  soonLabel,
  canSearchStudents,
}: {
  entries: readonly SearchEntry[];
  /** The "Soon" tag text (`nav.soon`). */
  soonLabel: string;
  /** The actor holds `students.view`. */
  canSearchStudents: boolean;
}) {
  const { locale, t } = useI18n();
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const placeholder = canSearchStudents ? t.search.placeholderStudents : t.search.placeholder;

  useEffect(() => {
    function onKeyDown(e: globalThis.KeyboardEvent) {
      if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.code === "KeyK") {
        e.preventDefault();
        setOpen(true);
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  function openPath(href: string) {
    setOpen(false);
    router.push(localizePath(locale, href));
  }

  return (
    <Dialog.Root open={open} onOpenChange={setOpen}>
      {/* A Dialog.Trigger, so focus returns here when the dialog closes. */}
      <Dialog.Trigger
        aria-keyshortcuts="Control+K Meta+K"
        className="flex h-10 min-w-0 flex-1 items-center gap-2 rounded-xl border border-brown-800/10 bg-cream/70 px-3 text-sm text-brown-500 transition-colors outline-none hover:border-brown-800/20 hover:bg-brand-50 focus-visible:ring-3 focus-visible:ring-ring/60 sm:max-w-sm dark:border-border dark:bg-white/5 dark:text-muted-foreground dark:hover:bg-white/10"
      >
        <Search aria-hidden className="size-4 shrink-0" />
        <span className="min-w-0 flex-1 truncate text-start">{placeholder}</span>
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
          <Dialog.Title className="sr-only">
            {canSearchStudents ? t.search.titleStudents : t.search.title}
          </Dialog.Title>
          {/* Mounted only while open, so every opening starts from an empty query. */}
          <SearchPanel
            entries={entries}
            soonLabel={soonLabel}
            canSearchStudents={canSearchStudents}
            onOpenPage={openPath}
            onOpenStudent={(exact) =>
              openPath(
                `/admin/students/${exact.studentId}` +
                  (exact.retired ? `?retired=${encodeURIComponent(exact.code)}` : ""),
              )
            }
          />
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

/**
 * The dialog's body: the query box, the list and the hint. With `canSearchStudents` it also
 * searches students (debounced 200 ms, the newest answer winning), opens a scanned card's
 * student straight away, and offers the camera scanner.
 */
export function SearchPanel({
  entries,
  soonLabel,
  canSearchStudents,
  onOpenPage,
  onOpenStudent,
}: {
  entries: readonly SearchEntry[];
  soonLabel: string;
  canSearchStudents: boolean;
  onOpenPage: (href: string) => void;
  onOpenStudent: (exact: { studentId: string; retired: boolean; code: string }) => void;
}) {
  const { locale, t } = useI18n();
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const [found, setFound] = useState<Found | null>(null);
  // A code that opened nothing: said in the panel while the box still holds it.
  const [notice, setNotice] = useState<Extract<CodeOutcome, { q: string }> | null>(null);
  const [controller] = useState(() =>
    createSearchController({ search: (q) => searchStudentsAction(q), onFound: setFound }),
  );
  const listRef = useRef<HTMLUListElement>(null);
  const baseId = useId();
  const listId = `${baseId}-list`;
  const optionId = (i: number) => `${baseId}-option-${i}`;

  const trimmed = query.trim();
  const students = canSearchStudents && found && found.q === trimmed ? found.results : [];
  const failed = found !== null && found.q === trimmed && found.failed;
  const settled = !canSearchStudents || trimmed === "" || (found !== null && found.q === trimmed);
  const noticeText =
    notice && notice.q === trimmed
      ? notice.kind === "notFound"
        ? t.search.noStudentWithCode
        : t.students.lookupInvalid
      : null;
  const options: Option[] = [
    ...searchPages(entries, query).map((entry): Option => ({ kind: "page", entry })),
    ...students.map((student): Option => ({ kind: "student", student })),
  ];
  const current = options.length === 0 ? -1 : Math.min(active, options.length - 1);

  // The dialog is open while the panel is mounted: closing cancels anything still pending.
  useEffect(() => {
    controller.activate();
    return () => controller.dispose();
  }, [controller]);

  // Search the students 200 ms after typing stops.
  useEffect(() => {
    if (canSearchStudents) controller.type(trimmed);
  }, [canSearchStudents, trimmed, controller]);

  // Keep the highlighted option visible when the list scrolls.
  useEffect(() => {
    if (current < 0) return;
    listRef.current
      ?.querySelector<HTMLElement>(`[data-index="${current}"]`)
      ?.scrollIntoView({ block: "nearest" });
  }, [current]);

  function open(option: Option) {
    if (option.kind === "page") onOpenPage(option.entry.href);
    else onOpenStudent({ studentId: option.student.id, retired: false, code: option.student.code });
  }

  /**
   * Looks a code up now: opens its student (true), or says why nothing opened. False when
   * nothing opened, or the dialog closed meanwhile.
   */
  async function openCode(code: string): Promise<boolean> {
    const outcome = await controller.lookupCode(code);
    if (!controller.isActive()) return false;
    if (outcome?.kind === "open") {
      onOpenStudent({ studentId: outcome.exact.studentId, retired: outcome.exact.retired, code: outcome.code });
      return true;
    }
    setNotice(outcome);
    return false;
  }

  async function submit() {
    // A card scanned (or its ID typed) into Ctrl+K opens that student (inactive and deleted
    // ones too), not a list; a student ID that opens nobody says so.
    if (canSearchStudents && parseScannedCode(trimmed)) {
      await openCode(trimmed);
      return;
    }
    if (current >= 0) open(options[current]);
  }

  async function onScan(raw: string) {
    const code = raw.trim();
    if (await openCode(code)) return;
    if (!controller.isActive()) return;
    setQuery(code);
    setActive(0);
  }

  function onInputKeyDown(e: KeyboardEvent<HTMLInputElement>) {
    if (e.key === "Enter" && !e.nativeEvent.isComposing) {
      e.preventDefault();
      void submit();
    } else if (options.length === 0) {
      return;
    } else if (e.key === "ArrowDown") {
      e.preventDefault();
      setActive((current + 1) % options.length);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setActive((current - 1 + options.length) % options.length);
    }
  }

  const firstStudent = options.findIndex((o) => o.kind === "student");
  const empty = options.length === 0 && settled;

  return (
    <>
      <div className="flex items-center gap-3 border-b border-brown-800/10 px-4 dark:border-border">
        <Search aria-hidden className="size-5 shrink-0 text-brown-500 dark:text-muted-foreground" />
        <input
          type="text"
          role="combobox"
          // Expanded only while the list shows results; with none it is hidden and
          // "no results" shows. The list element always exists, so it stays controlled.
          aria-expanded={options.length > 0}
          aria-controls={listId}
          aria-autocomplete="list"
          aria-activedescendant={current >= 0 ? optionId(current) : undefined}
          aria-label={canSearchStudents ? t.search.inputLabelStudents : t.search.inputLabel}
          placeholder={canSearchStudents ? t.search.placeholderStudents : t.search.placeholder}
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
        className={cn("overflow-y-auto overscroll-contain p-2", options.length === 0 && "hidden")}
      >
        {options.map((option, i) => {
          const selected = i === current;
          const row = cn(
            "flex cursor-pointer items-center gap-3 rounded-xl px-3 py-2.5 text-sm font-semibold",
            selected
              ? "bg-brand-50 text-espresso dark:bg-white/10 dark:text-foreground"
              : "text-espresso/80 dark:text-foreground/80",
          );
          const enter = (
            <CornerDownLeft
              aria-hidden
              className={cn(
                "size-4 shrink-0 text-brown-500 dark:text-muted-foreground",
                !selected && "invisible",
              )}
            />
          );
          return (
            <Fragment key={option.kind === "page" ? option.entry.key : option.student.id}>
              {i === firstStudent ? (
                <li
                  role="presentation"
                  className="px-3 pt-2 pb-1 text-xs font-bold text-brown-500 dark:text-muted-foreground"
                >
                  {t.search.students}
                </li>
              ) : null}
              <li
                id={optionId(i)}
                data-index={i}
                role="option"
                aria-selected={selected}
                onClick={() => open(option)}
                onMouseMove={() => {
                  if (!selected) setActive(i);
                }}
                className={row}
              >
                {option.kind === "page" ? (
                  <>
                    <NamedIcon
                      name={option.entry.icon}
                      aria-hidden
                      className="size-[1.125rem] shrink-0 text-brown-500 dark:text-brand-300/85"
                    />
                    <span className="min-w-0 flex-1 truncate">{option.entry.label}</span>
                    {option.entry.soon ? (
                      <span className="shrink-0 rounded-full bg-brand-100 px-2 py-0.5 text-[0.7rem] leading-none font-bold text-brown-800 dark:bg-white/10 dark:text-brand-200">
                        {soonLabel}
                      </span>
                    ) : null}
                  </>
                ) : (
                  <>
                    <UserRound
                      aria-hidden
                      className="size-[1.125rem] shrink-0 text-brown-500 dark:text-brand-300/85"
                    />
                    <span className="min-w-0 flex-1 truncate">
                      <bdi>{option.student.fullName}</bdi>
                    </span>
                    <span className="shrink-0 text-xs font-medium text-brown-500 dark:text-muted-foreground">
                      <bdi dir="ltr">{option.student.code}</bdi>
                      {" · "}
                      <bdi>
                        {localName({ name: option.student.levelName, nameEn: option.student.levelNameEn }, locale)}
                      </bdi>
                    </span>
                  </>
                )}
                {enter}
              </li>
            </Fragment>
          );
        })}
      </ul>

      {noticeText ? (
        <p role="alert" className="px-4 py-10 text-center text-sm font-semibold text-brown-500 dark:text-muted-foreground">
          {noticeText}
        </p>
      ) : empty ? (
        <p
          role="status"
          className="px-4 py-10 text-center text-sm font-semibold text-brown-500 dark:text-muted-foreground"
        >
          {failed ? t.search.failed : canSearchStudents ? t.search.emptyStudents : t.search.empty}
        </p>
      ) : !settled && options.length === 0 ? (
        <p role="status" className="px-4 py-10 text-center text-sm text-brown-500 dark:text-muted-foreground">
          {t.search.searching}
        </p>
      ) : null}

      {canSearchStudents ? (
        <div className="border-t border-brown-800/10 px-4 py-3 dark:border-border">
          <ScanField onCode={(raw) => void onScan(raw)} label={t.search.scanLabel} dir="ltr" />
        </div>
      ) : null}

      <p className="border-t border-brown-800/10 px-4 py-2.5 text-xs text-brown-500 dark:border-border dark:text-muted-foreground">
        {t.search.hint}
      </p>
    </>
  );
}
