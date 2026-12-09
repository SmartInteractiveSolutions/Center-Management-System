"use client";

import { FormField, selectClass } from "@/components/forms/FormField";
import { localName } from "@/i18n/local-name";
import { useI18n } from "@/i18n/I18nProvider";
import type { ActionResult } from "@/lib/action-result";

/** A set the actor may give (see `listAssignableSets`); `centerId` null means all branches. */
export type SetOption = { id: string; name: string; nameEn: string | null; centerId: string | null };

/**
 * Interim (Task 7 replaces it): a plain select submitting `permissionSetId`. All-branches
 * sets carry the scope next to the name (R3).
 */
export function PermissionSetSelect({
  id,
  sets,
  value,
  onChange,
  result,
}: {
  id: string;
  sets: readonly SetOption[];
  value: string;
  onChange: (next: string) => void;
  result: ActionResult<unknown> | null;
}) {
  const { t, locale } = useI18n();
  const s = t.staff;
  return (
    <FormField id={id} name="permissionSetId" label={s.permissionsTitle} result={result}>
      {(aria) => (
        <select
          id={id}
          name="permissionSetId"
          required
          value={value}
          onChange={(e) => onChange(e.target.value)}
          className={selectClass}
          {...aria}
        >
          {!sets.some((set) => set.id === value) && <option value="" disabled />}
          {sets.map((set) => (
            <option key={set.id} value={set.id}>
              {set.centerId === null
                ? `${localName(set, locale)} · ${s.allBranches}`
                : localName(set, locale)}
            </option>
          ))}
        </select>
      )}
    </FormField>
  );
}
