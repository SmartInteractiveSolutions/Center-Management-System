"use client";

import { useId, useState } from "react";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { formatNumber } from "@/i18n/format";
import { useI18n } from "@/i18n/I18nProvider";
import { interpolate } from "@/i18n/interpolate";

/**
 * Asks before sending a campaign again to its failed numbers. Those WhatsApp refused always go;
 * those with no clear answer may have got the message already, so they go only when ticked.
 */
export function ResendDialog({
  refused,
  unclear,
  alsoWaiting,
  disabled,
  onConfirm,
}: {
  refused: number;
  unclear: number;
  /** Numbers are still waiting in a paused campaign: it carries on to them too. */
  alsoWaiting: boolean;
  disabled: boolean;
  onConfirm: (unclear: boolean) => void;
}) {
  const { t, locale } = useI18n();
  const c = t.campaigns;
  const id = useId();
  const [withUnclear, setWithUnclear] = useState(false);
  const includeUnclear = unclear > 0 && withUnclear;

  return (
    <AlertDialog onOpenChange={() => setWithUnclear(false)}>
      <AlertDialogTrigger asChild>
        <Button type="button" disabled={disabled}>
          {c.resend}
        </Button>
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{c.resendTitle}</AlertDialogTitle>
          <AlertDialogDescription>
            {interpolate(c.resendRefused, { count: formatNumber(refused, locale) })}
          </AlertDialogDescription>
        </AlertDialogHeader>
        {unclear > 0 && (
          <div className="flex items-start gap-3 rounded-lg bg-muted/50 p-3">
            <Checkbox
              id={id}
              className="mt-0.5"
              checked={withUnclear}
              onCheckedChange={(v) => setWithUnclear(v === true)}
              aria-describedby={`${id}-hint`}
            />
            <div className="flex flex-col gap-1">
              <Label htmlFor={id} className="leading-snug">
                {interpolate(c.resendUnclear, { count: formatNumber(unclear, locale) })}
              </Label>
              <p id={`${id}-hint`} className="text-sm text-muted-foreground">
                {c.resendUnclearHint}
              </p>
            </div>
          </div>
        )}
        {alsoWaiting && <p className="text-sm">{c.resendPaused}</p>}
        <AlertDialogFooter>
          <AlertDialogCancel>{t.forms.cancel}</AlertDialogCancel>
          <AlertDialogAction disabled={refused === 0 && !includeUnclear} onClick={() => onConfirm(includeUnclear)}>
            {c.resend}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
