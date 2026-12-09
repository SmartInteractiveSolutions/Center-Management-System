"use client";

import { CheckIcon } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { useI18n } from "@/i18n/I18nProvider";
import { ACCESS_TABLE, PERMISSION_VERBS, toggleCell, type Permission } from "@/lib/permissions";

/** Area column, then one column per verb; shared by the header and every row from `md`. */
const COLUMNS = "md:grid md:grid-cols-[minmax(0,1fr)_repeat(4,4.5rem)] md:items-center";

/**
 * The access table (spec §5): one fieldset per area. From `md` it lays out as a table
 * (verbs as column headers); below, each area is a card of toggles named by their cells. A cell the
 * area doesn't have shows "—". Ticking a write ticks view; unticking view clears the row
 * (`toggleCell`). `readOnly` shows ✓ and — marks instead of inputs.
 */
export function AccessTable({
  value,
  onChange,
  readOnly = false,
  name,
}: {
  value: Permission[];
  onChange?: (next: Permission[]) => void;
  readOnly?: boolean;
  name?: string;
}) {
  const { t } = useI18n();
  const p = t.permissions;
  const s = t.permissionSets;
  const held = new Set<Permission>(value);

  return (
    <div className="flex flex-col gap-2 md:gap-0 md:overflow-hidden md:rounded-xl md:ring-1 md:ring-foreground/10">
      <div
        aria-hidden
        className={`hidden bg-muted px-3 py-2 text-xs font-bold text-muted-foreground ${COLUMNS}`}
      >
        <span>{s.area}</span>
        {PERMISSION_VERBS.map((verb) => (
          <span key={verb} className="text-center">
            {p.verbs[verb]}
          </span>
        ))}
      </div>

      {ACCESS_TABLE.map((row) => {
        const verbs: readonly string[] = row.verbs;
        return (
          <fieldset
            key={row.area}
            className={`min-w-0 rounded-xl p-3 ring-1 ring-foreground/10 md:rounded-none md:px-3 md:py-2 md:ring-0 md:not-last:border-b ${COLUMNS} ${row.built ? "" : "bg-muted/40"}`}
          >
            <legend
              className={`float-start mb-2 flex w-full flex-wrap items-center gap-2 font-bold md:mb-0 md:text-sm ${row.built ? "" : "text-muted-foreground"}`}
            >
              {p.areas[row.area]}
              {!row.built && <Badge variant="secondary">{s.soon}</Badge>}
            </legend>
            <div className="clear-both grid grid-cols-2 gap-2 md:contents">
              {PERMISSION_VERBS.map((verb) => {
                if (!verbs.includes(verb)) {
                  return (
                    <span key={verb} aria-hidden className="hidden text-center text-muted-foreground/60 md:block">
                      —
                    </span>
                  );
                }
                const key = `${row.area}.${verb}` as Permission;
                const label = p.cells[key];
                const on = held.has(key);
                if (readOnly) {
                  // Screen readers hear the granted cells only; an empty box marks one not granted.
                  return on ? (
                    <span key={verb} className="flex min-h-8 items-center gap-2 text-sm md:justify-center">
                      <CheckIcon aria-hidden className="size-4 shrink-0 text-primary" />
                      <span className="md:sr-only">{label}</span>
                    </span>
                  ) : (
                    <span
                      key={verb}
                      aria-hidden
                      className="flex min-h-8 items-center gap-2 text-sm text-muted-foreground md:justify-center"
                    >
                      <span className="size-4 shrink-0 rounded-[4px] border border-input" />
                      <span className="md:hidden">{label}</span>
                    </span>
                  );
                }
                return (
                  <label
                    key={verb}
                    title={label}
                    className="flex min-h-11 cursor-pointer items-center gap-2 rounded-lg px-2 text-sm ring-1 ring-foreground/10 has-checked:bg-primary/10 has-checked:ring-primary/40 md:min-h-8 md:justify-center md:ring-0 md:has-checked:bg-transparent"
                  >
                    <input
                      type="checkbox"
                      name={name ?? "permissions"}
                      value={key}
                      checked={on}
                      onChange={(e) => onChange?.(toggleCell(value, key, e.target.checked))}
                      aria-label={label}
                      className="size-4 shrink-0 accent-primary"
                    />
                    <span aria-hidden className="md:hidden">
                      {label}
                    </span>
                  </label>
                );
              })}
            </div>
          </fieldset>
        );
      })}
    </div>
  );
}
