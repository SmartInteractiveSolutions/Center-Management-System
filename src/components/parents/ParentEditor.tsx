"use client";

import Link from "next/link";
import { useActionState, useId, useState } from "react";
import { updateParentAction } from "@/app/[lang]/(admin)/admin/parents/actions";
import { FormField } from "@/components/forms/FormField";
import { SubmitButton } from "@/components/forms/SubmitButton";
import { useResultToast } from "@/components/forms/useResultToast";
import { Input } from "@/components/ui/input";
import { localizePath } from "@/i18n/config";
import { useI18n } from "@/i18n/I18nProvider";
import type { ActionResult } from "@/lib/action-result";

/**
 * A family's name and phones (`parents.edit`). One record per family, so the change shows for
 * every sibling at once. A phone another family holds is refused, with a link to that family.
 */
export function ParentEditor({ parent }: { parent: { id: string; name: string; phone: string; phone2: string | null } }) {
  const { t, locale } = useI18n();
  const s = t.parents;
  const uid = useId();
  const [state, action] = useActionState<ActionResult | null, FormData>(updateParentAction.bind(null, parent.id), null);
  useResultToast(state);
  // Controlled, so a refused save keeps what was typed.
  const [values, setValues] = useState({ name: parent.name, phone: parent.phone, phone2: parent.phone2 ?? "" });
  const set = (k: keyof typeof values) => (v: string) => setValues((p) => ({ ...p, [k]: v }));
  const taken = state && !state.ok ? state.fieldErrors?.phone : undefined;
  const otherId = taken?.code === "parentPhoneTaken" ? taken.params?.parentId : undefined;

  return (
    <form action={action} className="grid gap-4">
      <div className="grid gap-4 sm:grid-cols-2">
        <div className="sm:col-span-2">
          <FormField id={`${uid}-name`} name="name" label={s.name} result={state}>
            {(aria) => (
              <Input
                id={`${uid}-name`}
                name="name"
                required
                maxLength={80}
                autoComplete="off"
                value={values.name}
                onChange={(e) => set("name")(e.target.value)}
                {...aria}
              />
            )}
          </FormField>
        </div>
        <FormField id={`${uid}-phone`} name="phone" label={s.phone} result={state}>
          {(aria) => (
            <Input
              id={`${uid}-phone`}
              name="phone"
              type="tel"
              inputMode="tel"
              dir="ltr"
              className="text-start"
              required
              maxLength={20}
              autoComplete="off"
              value={values.phone}
              onChange={(e) => set("phone")(e.target.value)}
              {...aria}
            />
          )}
        </FormField>
        <FormField id={`${uid}-phone2`} name="phone2" label={`${s.phone2} (${s.optional})`} result={state}>
          {(aria) => (
            <Input
              id={`${uid}-phone2`}
              name="phone2"
              type="tel"
              inputMode="tel"
              dir="ltr"
              className="text-start"
              maxLength={20}
              autoComplete="off"
              value={values.phone2}
              onChange={(e) => set("phone2")(e.target.value)}
              {...aria}
            />
          )}
        </FormField>
      </div>
      {typeof otherId === "string" && (
        <Link
          href={localizePath(locale, `/admin/parents/${otherId}`)}
          className="w-fit text-sm font-medium underline underline-offset-4"
        >
          {s.openOtherParent}
        </Link>
      )}
      <p className="text-sm text-muted-foreground">{s.editNote}</p>
      <div>
        <SubmitButton>{s.save}</SubmitButton>
      </div>
    </form>
  );
}
