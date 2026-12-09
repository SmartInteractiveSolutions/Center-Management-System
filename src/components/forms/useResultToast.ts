"use client";

import { useEffect, useRef } from "react";
import { toast } from "sonner";
import type { ActionResult } from "@/lib/action-result";
import { formatError } from "@/i18n/format-error";
import { useI18n } from "@/i18n/I18nProvider";

/** Toasts `success` ("Saved" by default) on success, or the translated error, once per result object. */
export function useResultToast(result: ActionResult<unknown> | null | undefined, success?: string): void {
  const { t, locale } = useI18n();
  const shown = useRef<object | null>(null);
  useEffect(() => {
    if (!result || shown.current === result) return;
    shown.current = result;
    if (result.ok) toast.success(success ?? t.toast.saved);
    else toast.error(formatError(t.errors, locale, result.error));
  }, [result, t, locale, success]);
}
