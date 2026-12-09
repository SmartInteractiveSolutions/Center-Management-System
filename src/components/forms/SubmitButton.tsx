"use client";

import type { ComponentProps } from "react";
import { useFormStatus } from "react-dom";
import { Loader2Icon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useI18n } from "@/i18n/I18nProvider";

/** A submit button that disables itself and shows "Saving…" while its form is pending. */
export function SubmitButton({
  children,
  disabled,
  ...props
}: Omit<ComponentProps<typeof Button>, "type">) {
  const { pending } = useFormStatus();
  const { t } = useI18n();
  return (
    <Button type="submit" disabled={disabled || pending} aria-busy={pending} {...props}>
      {pending ? (
        <>
          <Loader2Icon aria-hidden className="animate-spin" />
          {t.forms.saving}
        </>
      ) : (
        children
      )}
    </Button>
  );
}
