"use client";

import { useActionState, useEffect, useId, useRef } from "react";
import { toast } from "sonner";
import { changeOwnPasswordAction } from "@/app/[lang]/(admin)/admin/account/password/actions";
import { FormField } from "@/components/forms/FormField";
import { SubmitButton } from "@/components/forms/SubmitButton";
import { Input } from "@/components/ui/input";
import { formatError } from "@/i18n/format-error";
import { useI18n } from "@/i18n/I18nProvider";
import type { ActionResult } from "@/lib/action-result";

/** Change the signed-in user's own password. Inputs are uncontrolled; only result codes live in state. */
export function ChangePasswordForm() {
  const { t, locale } = useI18n();
  const s = t.password;
  const uid = useId();
  const [state, action] = useActionState<ActionResult<unknown> | null, FormData>(changeOwnPasswordAction, null);
  const shown = useRef<object | null>(null);
  useEffect(() => {
    if (!state || shown.current === state) return;
    shown.current = state;
    if (state.ok) toast.success(t.toast.passwordChanged);
    else toast.error(formatError(t.errors, locale, state.error));
  }, [state, t, locale]);

  const field = (name: "currentPassword" | "newPassword" | "confirmPassword", label: string, complete: string, hint?: string) => (
    <FormField id={`${uid}-${name}`} name={name} label={label} hint={hint} result={state}>
      {(aria) => (
        <Input
          id={`${uid}-${name}`}
          name={name}
          type="password"
          required
          dir="ltr"
          className="text-start"
          maxLength={128}
          autoComplete={complete}
          {...aria}
        />
      )}
    </FormField>
  );

  return (
    <form action={action} className="grid gap-4">
      {field("currentPassword", s.current, "current-password")}
      {field("newPassword", s.new, "new-password", s.hint)}
      {field("confirmPassword", s.confirm, "new-password")}
      <div>
        <SubmitButton>{s.submit}</SubmitButton>
      </div>
    </form>
  );
}
