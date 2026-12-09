"use client";

import { useId } from "react";
import { FieldError, fieldErrorId } from "@/components/forms/FieldError";
import { hasFieldError } from "@/components/forms/FormField";
import { useI18n } from "@/i18n/I18nProvider";
import type { ActionResult } from "@/lib/action-result";
import type { Permission } from "@/lib/permissions";

/** Controlled checklist; submits every ticked permission as `permissions`. */
export function PermissionsChecklist({
  options,
  labels,
  locked = [],
  value,
  onChange,
  result,
}: {
  options: readonly Permission[];
  labels: Record<Permission, string>;
  /** Held by the account but not grantable by the actor: shown checked and disabled, still submitted. */
  locked?: readonly Permission[];
  value: Permission[];
  onChange: (next: Permission[]) => void;
  result: ActionResult<unknown> | null;
}) {
  const { t } = useI18n();
  const uid = useId();
  const err = hasFieldError(result, "permissions");
  return (
    <fieldset className="flex flex-col gap-2" aria-describedby={err ? fieldErrorId("permissions") : undefined}>
      <legend className="mb-1 text-sm font-medium">{t.staff.permissionsTitle}</legend>
      <p className="text-xs text-muted-foreground">{t.staff.permissionsHelp}</p>
      <div className="grid gap-2 sm:grid-cols-2">
        {options.map((p) => {
          const id = `${uid}-${p}`;
          return (
            <label key={p} htmlFor={id} className="flex items-center gap-2 text-sm">
              <input
                id={id}
                type="checkbox"
                name="permissions"
                value={p}
                checked={value.includes(p)}
                onChange={(e) =>
                  onChange(e.target.checked ? [...value, p] : value.filter((x) => x !== p))
                }
                className="size-4 accent-primary"
              />
              {labels[p]}
            </label>
          );
        })}
        {locked.map((p) => {
          const id = `${uid}-locked-${p}`;
          return (
            <div key={p} className="flex flex-col text-sm">
              <label htmlFor={id} className="flex items-center gap-2 text-muted-foreground">
                <input id={id} type="checkbox" checked disabled readOnly className="size-4 accent-primary" />
                {labels[p]}
              </label>
              <input type="hidden" name="permissions" value={p} />
              <span className="ps-6 text-xs text-muted-foreground">{t.staff.lockedPermission}</span>
            </div>
          );
        })}
      </div>
      <FieldError result={result} name="permissions" />
    </fieldset>
  );
}
