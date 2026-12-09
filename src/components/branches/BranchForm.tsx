"use client";

import { useActionState, useEffect, useId, useState } from "react";
import { createBranchAction, updateBranchAction } from "@/app/[lang]/(admin)/admin/branches/actions";
import { FieldError, fieldErrorId } from "@/components/forms/FieldError";
import { SubmitButton } from "@/components/forms/SubmitButton";
import { useResultToast } from "@/components/forms/useResultToast";
import { Button } from "@/components/ui/button";
import { DialogClose, DialogFooter } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useI18n } from "@/i18n/I18nProvider";
import type { ActionResult } from "@/lib/action-result";
import type { BranchRow } from "@/server/branches/branches";

type Values = {
  name: string;
  nameEn: string;
  address: string;
  addressEn: string;
  mapUrl: string;
  phones: string;
  code: string;
  codePrefix: string;
};

function Field({
  id,
  name,
  label,
  hint,
  result,
  value,
  onChange,
  ltr = false,
  required = false,
  maxLength,
}: {
  id: string;
  name: keyof Values;
  label: string;
  hint?: string;
  result: ActionResult<unknown> | null;
  value: string;
  onChange: (v: string) => void;
  ltr?: boolean;
  required?: boolean;
  maxLength?: number;
}) {
  const hasError = !!result && !result.ok && !!result.fieldErrors?.[name];
  const describedBy = [hasError ? fieldErrorId(name) : null, hint ? `${id}-hint` : null]
    .filter(Boolean)
    .join(" ");
  return (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor={id}>{label}</Label>
      <Input
        id={id}
        name={name}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        dir={ltr ? "ltr" : undefined}
        className={ltr ? "text-start" : undefined}
        required={required}
        maxLength={maxLength}
        aria-invalid={hasError || undefined}
        aria-describedby={describedBy || undefined}
        autoComplete="off"
      />
      {hint && (
        <p id={`${id}-hint`} className="text-xs text-muted-foreground">
          {hint}
        </p>
      )}
      <FieldError result={result} name={name} />
    </div>
  );
}

/** Add (no `branch`) or edit a branch. Code and prefix are only typed on add; on edit they are read-only. */
export function BranchForm({ branch, onDone }: { branch: BranchRow | null; onDone: () => void }) {
  const { t } = useI18n();
  const b = t.branches;
  const uid = useId();
  const action = branch ? updateBranchAction.bind(null, branch.id) : createBranchAction;
  const [state, formAction] = useActionState<ActionResult<unknown> | null, FormData>(action, null);
  useResultToast(state);
  useEffect(() => {
    if (state?.ok) onDone();
  }, [state, onDone]);

  // Controlled, so a failed save keeps what was typed (React resets uncontrolled forms after an action).
  const [values, setValues] = useState<Values>({
    name: branch?.name ?? "",
    nameEn: branch?.nameEn ?? "",
    address: branch?.address ?? "",
    addressEn: branch?.addressEn ?? "",
    mapUrl: branch?.mapUrl ?? "",
    phones: branch?.phones ?? "",
    code: "",
    codePrefix: "",
  });
  const bind = (name: keyof Values) => ({
    id: `${uid}-${name}`,
    name,
    value: values[name],
    result: state,
    onChange: (v: string) => setValues((s) => ({ ...s, [name]: v })),
  });

  return (
    <form action={formAction} className="grid gap-4">
      {branch ? (
        <dl className="grid grid-cols-2 gap-3 text-sm">
          <div>
            <dt className="text-muted-foreground">{b.code}</dt>
            <dd dir="ltr" className="text-start font-medium">
              {branch.code}
            </dd>
          </div>
          <div>
            <dt className="text-muted-foreground">{b.prefix}</dt>
            <dd dir="ltr" className="text-start font-medium">
              {branch.codePrefix}
            </dd>
          </div>
        </dl>
      ) : (
        <div className="grid grid-cols-2 gap-3">
          <Field {...bind("code")} label={b.code} hint={b.codeHint} ltr required maxLength={30} />
          <Field {...bind("codePrefix")} label={b.prefix} hint={b.prefixHint} ltr required maxLength={3} />
        </div>
      )}
      <Field {...bind("name")} label={b.name} required maxLength={80} />
      <Field {...bind("nameEn")} label={`${b.nameEn} (${b.optional})`} maxLength={80} />
      <Field {...bind("address")} label={`${b.address} (${b.optional})`} maxLength={200} />
      <Field {...bind("addressEn")} label={`${b.addressEn} (${b.optional})`} maxLength={200} />
      <Field {...bind("mapUrl")} label={`${b.mapUrl} (${b.optional})`} ltr />
      <Field {...bind("phones")} label={`${b.phones} (${b.optional})`} ltr maxLength={100} />
      <DialogFooter>
        <DialogClose asChild>
          <Button type="button" variant="outline">
            {t.forms.cancel}
          </Button>
        </DialogClose>
        <SubmitButton>{branch ? b.save : b.create}</SubmitButton>
      </DialogFooter>
    </form>
  );
}
