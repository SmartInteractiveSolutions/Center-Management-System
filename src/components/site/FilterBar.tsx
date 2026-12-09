"use client";

import { ChevronDown } from "lucide-react";
import Form from "next/form";
import { useId, useState, type FormEvent } from "react";

export type FilterOption = { value: string; label: string };

/** One `<select>`: its query param, its visible label, the current value ("" = all) and its choices. */
export type FilterField = {
  name: string;
  label: string;
  value: string;
  /** The first choice, with the empty value: "All branches", "All subjects", … */
  allLabel: string;
  options: FilterOption[];
};

/**
 * A filter form for the website's lists. Without JavaScript it is a plain GET form: pick,
 * press the button, and the page reloads with the query params. With JavaScript (next/form)
 * the same submit becomes a client-side navigation, and changing a select submits at once,
 * keeping the focus on it. Every word comes from props.
 */
export function FilterBar({
  action,
  fields,
  hidden = [],
  t,
}: {
  /** The page path, e.g. `/en/teachers`. */
  action: string;
  fields: FilterField[];
  /** Params carried along unchanged, e.g. the chosen branch on the timetable. */
  hidden?: { name: string; value: string }[];
  t: { filter: string };
}) {
  const baseId = useId();

  function submitOnChange(e: FormEvent<HTMLFormElement>) {
    if (e.target instanceof HTMLSelectElement) e.currentTarget.requestSubmit();
  }

  return (
    <Form
      action={action}
      scroll={false}
      onChange={submitOnChange}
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
    </Form>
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
