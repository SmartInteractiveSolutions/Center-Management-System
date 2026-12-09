"use client";

import { FormField, selectClass } from "@/components/forms/FormField";
import { localName } from "@/i18n/local-name";
import { useI18n } from "@/i18n/I18nProvider";
import type { ActionResult } from "@/lib/action-result";

/** A set the actor may give (see `listAssignableSets`); `centerId` null means all branches. */
export type SetOption = { id: string; name: string; nameEn: string | null; centerId: string | null };

/**
 * The «الصلاحية» select, submitting `permissionSetId`. It is required and starts on an empty
 * choice, so a set is always picked on purpose (R11). All-branches sets carry the scope next
 * to the name (R3). `extra` is the account's current set when the actor can't give it, so
 * the select still shows what the account holds.
 */
export function PermissionSetSelect({
  id,
  sets,
  extra = null,
  value,
  onChange,
  result,
}: {
  id: string;
  sets: readonly SetOption[];
  extra?: { id: string; name: string; nameEn: string | null } | null;
  value: string;
  onChange: (next: string) => void;
  result: ActionResult<unknown> | null;
}) {
  const { t, locale } = useI18n();
  return (
    <FormField id={id} name="permissionSetId" label={t.staff.set} hint={t.staff.setHint} result={result}>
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
          <option value="" disabled>
            {t.groups.choose}
          </option>
          {extra && !sets.some((set) => set.id === extra.id) && (
            <option value={extra.id}>{localName(extra, locale)}</option>
          )}
          {sets.map((set) => (
            <option key={set.id} value={set.id}>
              {set.centerId === null
                ? `${localName(set, locale)} (${t.permissionSets.allBranches})`
                : localName(set, locale)}
            </option>
          ))}
        </select>
      )}
    </FormField>
  );
}
