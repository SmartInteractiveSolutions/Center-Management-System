import type { ReactNode } from "react";
import { selectClass } from "@/components/forms/select-class";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

export type FilterField =
  | { kind: "date" | "text" | "number"; name: string; label: string; value: string; min?: number }
  | { kind: "select"; name: string; label: string; value: string; any: string; options: { value: string; label: string }[] }
  | { kind: "check"; name: string; label: string; checked: boolean };

/**
 * A page's filters as a plain GET form, so a filtered page has its own address. Give it a `key`
 * of the current filters: its fields are uncontrolled. Never printed.
 */
export function FilterForm({
  action,
  fields,
  hidden = {},
  submit,
  children,
}: {
  action: string;
  fields: FilterField[];
  hidden?: Record<string, string>;
  submit: string;
  /** More buttons beside the submit one. */
  children?: ReactNode;
}) {
  return (
    <form
      method="get"
      action={action}
      className="grid grid-cols-1 items-end gap-3 rounded-xl bg-card p-4 ring-1 ring-foreground/10 min-[480px]:grid-cols-2 lg:grid-cols-4 print:hidden"
    >
      {Object.entries(hidden).map(([name, value]) => (
        <input key={name} type="hidden" name={name} value={value} />
      ))}
      {fields.map((f) => {
        const id = `filter-${f.name}`;
        if (f.kind === "check") {
          return (
            <label key={f.name} htmlFor={id} className="flex min-h-8 items-center gap-2 text-sm font-medium">
              <input id={id} type="checkbox" name={f.name} value="1" defaultChecked={f.checked} className="size-4 accent-primary" />
              {f.label}
            </label>
          );
        }
        return (
          <div key={f.name} className="flex min-w-0 flex-col gap-1.5">
            <Label htmlFor={id}>{f.label}</Label>
            {f.kind === "select" ? (
              <select id={id} name={f.name} defaultValue={f.value} className={selectClass}>
                <option value="">{f.any}</option>
                {f.options.map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.label}
                  </option>
                ))}
              </select>
            ) : (
              <Input
                id={id}
                type={f.kind}
                name={f.name}
                min={f.min}
                dir={f.kind === "text" ? "auto" : undefined}
                maxLength={f.kind === "text" ? 80 : undefined}
                autoComplete="off"
                defaultValue={f.value}
              />
            )}
          </div>
        );
      })}
      <div className="flex flex-wrap gap-2">
        <Button type="submit">{submit}</Button>
        {children}
      </div>
    </form>
  );
}
