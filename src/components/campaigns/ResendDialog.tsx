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
 * Asks before sending a campaign again: to the numbers WhatsApp refused (`refused`), or, as a choice
 * of its own, to those that may have got the message already (`unclear`). The second only goes once
 * a person says they checked the phone: most of those would get it twice.
 */
export function ResendDialog({
  kind,
  count,
  alsoWaiting,
  disabled,
  onConfirm,
}: {
  kind: "refused" | "unclear";
  count: number;
  /** Numbers are still waiting in a paused campaign: it carries on to them too. */
  alsoWaiting: boolean;
  disabled: boolean;
  onConfirm: () => void;
}) {
  const { t, locale } = useI18n();
  const c = t.campaigns;
  const id = useId();
  /** The count the person ticked for: when it changes under an open window, they tick again. */
  const [checkedCount, setCheckedCount] = useState<number | null>(null);
  const checked = checkedCount === count;
  const unclear = kind === "unclear";
  const label = unclear ? c.resendUnclear : c.resend;

  return (
    <AlertDialog onOpenChange={() => setCheckedCount(null)}>
      <AlertDialogTrigger asChild>
        <Button type="button" variant={unclear ? "outline" : "default"} disabled={disabled}>
          {label}
        </Button>
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{unclear ? c.resendUnclearTitle : c.resendTitle}</AlertDialogTitle>
          <AlertDialogDescription>
            {interpolate(unclear ? c.resendUnclearBody : c.resendRefused, { count: formatNumber(count, locale) })}
          </AlertDialogDescription>
        </AlertDialogHeader>
        {unclear && (
          <div className="flex items-start gap-3 rounded-lg bg-muted/50 p-3">
            <Checkbox id={id} className="mt-0.5" checked={checked} onCheckedChange={(v) => setCheckedCount(v === true ? count : null)} />
            <Label htmlFor={id} className="leading-snug">
              {c.resendUnclearCheck}
            </Label>
          </div>
        )}
        {alsoWaiting && <p className="text-sm">{c.resendPaused}</p>}
        <AlertDialogFooter>
          <AlertDialogCancel>{t.forms.cancel}</AlertDialogCancel>
          <AlertDialogAction disabled={unclear && !checked} onClick={onConfirm}>
            {label}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
