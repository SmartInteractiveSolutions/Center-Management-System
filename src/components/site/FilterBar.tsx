"use client";

import { ChevronDown } from "lucide-react";
import { useRouter } from "next/navigation";
import { useId, useState, useTransition, type FormEvent, type ReactNode } from "react";

export type FilterOption = { value: string; label: string };

/** One `<select>`: its query param, its visible label, the current value ("" = all) and its choices. */
export type FilterField = {
  name: string;
  label: string;
  value: string;
  /** The first choice, with the empty value: "All branches", "All subjects", … */
  allLabel: string;
  options: FilterOption[];
  /**
   * Params that depend on this one, dropped when it changes: another branch's subject
   * id is meaningless, so the branch clears `subject`.
   */
  clears?: string[];
};

/**
 * Where a filter submit goes: `action` plus the submitted values as query params, leaving
 * out the empty ones (no `?branch=`) and those cleared by a field whose value changed.
 */
export function filterHref(
  action: string,
  entries: Iterable<[string, FormDataEntryValue]>,
  fields: FilterField[],
): string {
  const submitted = [...entries].filter(
    (e): e is [string, string] => typeof e[1] === "string" && e[1] !== "",
  );
  const valueOf = (name: string) => submitted.find(([n]) => n === name)?.[1] ?? "";
  const cleared = new Set(
    fields.filter((f) => f.clears && valueOf(f.name) !== f.value).flatMap((f) => f.clears ?? []),
  );
  const query = new URLSearchParams(submitted.filter(([n]) => !cleared.has(n))).toString();
  return query ? `${action}?${query}` : action;
}

/**
 * The results a filter drives. While a filter navigation is in flight they are marked
 * `aria-busy` and dimmed; the fade only animates for visitors who allow motion.
 */
export function FilterResults({ pending, children }: { pending: boolean; children?: ReactNode }) {
  return (
    <div
      aria-busy={pending || undefined}
      className="motion-safe:transition-opacity motion-safe:duration-200 aria-busy:opacity-55"
    >
      {children}
    </div>
  );
}

/**
 * A filter form for the website's lists, followed by the results it drives (`children`).
 * Without JavaScript it is a plain GET form: pick, press the button, and the page reloads
 * with the query params. With JavaScript the submit becomes a client-side navigation to a
 * clean URL (see `filterHref`): changing a select navigates at once and replaces the
 * history entry, so Back leaves the page instead of undoing each pick; pressing the button
 * pushes one. The focus stays on the select. Every word comes from props.
 */
export function FilterBar({
  action,
  fields,
  hidden = [],
  t,
  children,
}: {
  /** The page path, e.g. `/en/teachers`. */
  action: string;
  fields: FilterField[];
  /** Params carried along unchanged, e.g. the chosen branch on the timetable. */
  hidden?: { name: string; value: string }[];
  t: { filter: string };
  children?: ReactNode;
}) {
  const baseId = useId();
  const router = useRouter();
  const [pending, startTransition] = useTransition();

  function go(form: HTMLFormElement, how: "push" | "replace") {
    const href = filterHref(action, new FormData(form), fields);
    startTransition(() => router[how](href, { scroll: false }));
  }

  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    go(e.currentTarget, "push");
  }

  function change(e: FormEvent<HTMLFormElement>) {
    if (e.target instanceof HTMLSelectElement) go(e.currentTarget, "replace");
  }

  return (
    <>
      <form
        action={action}
        onSubmit={submit}
        onChange={change}
        className="flex flex-wrap items-end gap-4 border-y border-brown-500/20 py-5 dark:border-cream/15"
      >
        {hidden.map((h) => (
          <input key={h.name} type="hidden" name={h.name} value={h.value} />
        ))}
        {fields.map((field) => (
          // A new set of choices (another branch's subjects) starts a fresh select.
          <FilterSelect
            key={`${field.name}:${field.options.map((o) => o.value).join(",")}`}
            id={`${baseId}-${field.name}`}
            field={field}
          />
        ))}
        <button
          type="submit"
          className="inline-flex h-11 items-center justify-center rounded-full bg-brown-500 px-6 text-base font-bold text-cream transition-colors outline-none hover:bg-brown-800 focus-visible:ring-3 focus-visible:ring-ring/60 focus-visible:ring-offset-2 focus-visible:ring-offset-cream dark:bg-brand-500 dark:text-espresso dark:hover:bg-brand-300 dark:focus-visible:ring-offset-espresso"
        >
          {t.filter}
        </button>
      </form>
      {children === undefined ? null : <FilterResults pending={pending}>{children}</FilterResults>}
    </>
  );
}

function FilterSelect({ id, field }: { id: string; field: FilterField }) {
  // Follows the URL (back and forward) while staying controlled between navigations.
  const [value, setValue] = useState(field.value);
  const [shown, setShown] = useState(field.value);
  if (field.value !== shown) {
    setShown(field.value);
    setValue(field.value);
  }

  return (
    <div className="flex w-full flex-col gap-2 sm:w-64">
      <label htmlFor={id} className="text-sm font-bold text-brown-800 dark:text-cream/80">
        {field.label}
      </label>
      <div className="relative">
        <select
          id={id}
          name={field.name}
          value={value}
          onChange={(e) => setValue(e.target.value)}
          className="h-11 w-full appearance-none truncate rounded-full border border-brown-500/35 bg-cream ps-4 pe-10 text-base text-espresso transition-colors outline-none hover:border-brown-500 focus-visible:border-brown-500 focus-visible:ring-3 focus-visible:ring-ring/60 dark:border-cream/25 dark:bg-espresso dark:text-cream dark:[color-scheme:dark] dark:hover:border-cream/60"
        >
          <option value="">{field.allLabel}</option>
          {field.options.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </select>
        <ChevronDown
          aria-hidden
          className="pointer-events-none absolute end-4 top-1/2 size-4 -translate-y-1/2 text-brown-500 dark:text-brand-300"
        />
      </div>
    </div>
  );
}
