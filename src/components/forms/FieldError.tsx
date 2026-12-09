"use client";

import type { ActionResult } from "@/lib/action-result";
import { formatError } from "@/i18n/format-error";
import { useI18n } from "@/i18n/I18nProvider";

/** The id to put in the input's `aria-describedby`. */
export function fieldErrorId(name: string): string {
  return `${name}-error`;
}

/** The message for one field of a failed result, or nothing. */
export function FieldError({
  result,
  name,
}: {
  result: ActionResult<unknown> | null | undefined;
  name: string;
}) {
  const { t, locale } = useI18n();
  if (!result || result.ok) return null;
  const error = result.fieldErrors?.[name];
  if (!error) return null;
  return (
    <p id={fieldErrorId(name)} role="alert" className="text-sm text-destructive">
      {formatError(t.errors, locale, error)}
    </p>
  );
}
