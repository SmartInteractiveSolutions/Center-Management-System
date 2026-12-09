"use client";

import { useActionState, useId, useState } from "react";
import { setAccountPermissionSetAction } from "@/app/[lang]/(admin)/admin/staff/actions";
import { SubmitButton } from "@/components/forms/SubmitButton";
import { useResultToast } from "@/components/forms/useResultToast";
import { AccessTable } from "@/components/permission-sets/AccessTable";
import { useI18n } from "@/i18n/I18nProvider";
import type { ActionResult } from "@/lib/action-result";
import type { Permission } from "@/lib/permissions";
import type { AssignableSet } from "@/server/permission-sets";
import { PermissionSetSelect } from "./PermissionSetSelect";

/**
 * A staff account's set on its page: a select and Save, with a read-only preview of what the
 * selected set allows. The set can be changed but never cleared (R11); with none yet, the
 * account is asked for one. `currentPermissions` are the current set's effective cells, so
 * the preview stays right when the actor can't give that set.
 */
export function PermissionSetPicker({
  accountId,
  current,
  sets,
  currentPermissions,
}: {
  accountId: string;
  current: { id: string; name: string; nameEn: string | null } | null;
  sets: AssignableSet[];
  currentPermissions: Permission[];
}) {
  const { t } = useI18n();
  const s = t.staff;
  const uid = useId();
  const [state, action] = useActionState<ActionResult<unknown> | null, FormData>(
    setAccountPermissionSetAction.bind(null, accountId),
    null,
  );
  useResultToast(state);
  // Controlled, so a failed save keeps the choice.
  const [setId, setSetId] = useState(current?.id ?? "");

  const preview: Permission[] | null =
    setId === current?.id
      ? currentPermissions
      : (sets.find((x) => x.id === setId)?.permissions ?? null);
  const offerable = sets.length > 0 || current !== null;

  return (
    <div className="grid gap-4">
      {current === null && (
        <p role="status" className="rounded-lg bg-muted p-3 text-sm">
          {s.needsSet}
        </p>
      )}
      {offerable ? (
        <form action={action} className="grid gap-4 sm:max-w-sm">
          <PermissionSetSelect
            id={`${uid}-set`}
            sets={sets}
            extra={current}
            value={setId}
            onChange={setSetId}
            result={state}
          />
          <div className="flex justify-end">
            <SubmitButton disabled={setId === "" || setId === current?.id}>{s.save}</SubmitButton>
          </div>
        </form>
      ) : (
        <p className="text-sm text-muted-foreground">{s.noSetsAvailable}</p>
      )}
      {preview && (
        <section aria-labelledby={`${uid}-grants`} className="grid gap-2">
          <h3 id={`${uid}-grants`} className="text-sm font-medium">
            {s.setGrants}
          </h3>
          <AccessTable value={preview} readOnly />
        </section>
      )}
    </div>
  );
}
