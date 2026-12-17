"use client";

import { useId, useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import type { Locale } from "@/i18n/config";
import { fill } from "@/i18n/fill";
import { formatError } from "@/i18n/format-error";
import type { ClientDictionary } from "@/i18n/get-dictionary";
import { useI18n } from "@/i18n/I18nProvider";
import type { ErrorPayload } from "@/lib/errors";
import { formatMoneyPiasters, parseMoneyToPiasters } from "@/lib/money";
import type { ChargeRow } from "@/server/payments/ledger";
import { chargeLabelText } from "./labels";

// Fixing a student's money (spec 2026-12-14-payments-design §5.7): cancel a receipt, forgive or
// change a fee, give credit back. One dialog, a form per kind, each with a reason. The tab owns
// which fix is open and runs it; what is typed lives in the form, which is gone once it closes.

/** The fix a dialog is open for, with the figures shown when it was opened (piasters). */
export type Fix =
  | { kind: "void"; paymentId: string; receiptNo: number; amount: number }
  | { kind: "waive"; charge: ChargeRow }
  | { kind: "adjust"; charge: ChargeRow }
  | { kind: "refund"; credit: number };

/** What was typed: `amount` (piasters) only for a change and a refund. */
export type FixInput = { amount: number | null; reason: string };

const REASON_MAX = 200;

/**
 * The typed text as the fix's input, or null while it can't be sent; `amountError` says what is
 * wrong with a typed amount. The server checks the same limits again.
 */
export function readFix(
  fix: Fix,
  amountText: string,
  reasonText: string,
): { input: FixInput | null; amountError: ErrorPayload | null } {
  const reason = reasonText.trim();
  if (fix.kind === "void" || fix.kind === "waive") {
    return { input: reason ? { amount: null, reason } : null, amountError: null };
  }
  if (amountText.trim() === "") return { input: null, amountError: null };
  const amount = parseMoneyToPiasters(amountText);
  if (amount === null || amount <= 0) return { input: null, amountError: { code: "invalidAmount" } };
  if (fix.kind === "adjust" && amount < fix.charge.paid) return { input: null, amountError: { code: "belowPaid" } };
  if (fix.kind === "refund" && amount > fix.credit) return { input: null, amountError: { code: "overCredit" } };
  return { input: reason ? { amount, reason } : null, amountError: null };
}

/**
 * The values a fix's texts are filled with; `amount` is `done`, the figure it really ran with,
 * else the one shown when its dialog opened.
 */
function parts(fix: Fix, locale: Locale, done: number | null = null): Record<string, ReactNode> {
  const money = (p: number) => <bdi>{formatMoneyPiasters(p, locale)}</bdi>;
  switch (fix.kind) {
    case "void":
      return { no: fix.receiptNo, amount: money(fix.amount) };
    case "waive":
      return { label: <bdi>{chargeLabelText(fix.charge.label, locale)}</bdi>, amount: money(done ?? fix.charge.remaining) };
    case "adjust":
      return {
        label: <bdi>{chargeLabelText(fix.charge.label, locale)}</bdi>,
        amount: money(done ?? fix.charge.amount),
        paid: money(fix.charge.paid),
      };
    case "refund":
      return { amount: money(done ?? fix.credit) };
  }
}

/** What a fix is called: «إلغاء إيصال رقم 12». */
export function fixTitle(t: ClientDictionary, locale: Locale, fix: Fix): ReactNode {
  return fill(t.payments.fix[fix.kind].title, parts(fix, locale));
}

/**
 * What a finished fix did: «اتلغى إيصال رقم 12 (80 ج.م)». `amount` is what was typed, or what
 * the server forgave (the fee may have been part paid since the dialog opened); null for a
 * receipt, whose amount never changes.
 */
export function fixDone(t: ClientDictionary, locale: Locale, fix: Fix, amount: number | null): ReactNode {
  return fill(t.payments.fix[fix.kind].done, parts(fix, locale, amount));
}

type FormProps = {
  fix: Fix;
  studentName: string;
  saving: boolean;
  /** Why the server refused what was typed. */
  error: ErrorPayload | null;
  onClose: () => void;
  onSubmit: (input: FixInput) => void;
};

function FixForm({ fix, studentName, saving, error, onClose, onSubmit }: FormProps) {
  const { t, locale } = useI18n();
  const f = t.payments.fix;
  const uid = useId();
  const [amountText, setAmountText] = useState("");
  const [reason, setReason] = useState("");
  const { input, amountError } = readFix(fix, amountText, reason);
  return (
    <>
      <DialogHeader>
        <DialogTitle>{fixTitle(t, locale, fix)}</DialogTitle>
        <DialogDescription>
          {fill(f[fix.kind].body, { ...parts(fix, locale), name: <bdi>{studentName}</bdi> })}
        </DialogDescription>
      </DialogHeader>
      <form
        className="grid gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          if (input) onSubmit(input);
        }}
      >
        {(fix.kind === "adjust" || fix.kind === "refund") && (
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={`${uid}-amount`}>{f[fix.kind].amount}</Label>
            <Input
              id={`${uid}-amount`}
              dir="ltr"
              inputMode="decimal"
              autoComplete="off"
              maxLength={20}
              className="text-start"
              value={amountText}
              readOnly={saving}
              aria-invalid={amountError !== null}
              aria-describedby={`${uid}-amount-hint`}
              onChange={(e) => setAmountText(e.target.value)}
            />
            <p
              id={`${uid}-amount-hint`}
              className={amountError ? "text-sm text-destructive" : "text-xs text-muted-foreground"}
            >
              {amountError ? formatError(t.errors, locale, amountError) : t.payments.collect.amountHint}
            </p>
          </div>
        )}
        <div className="flex flex-col gap-1.5">
          <Label htmlFor={`${uid}-reason`}>{f.reason}</Label>
          <Input
            id={`${uid}-reason`}
            autoComplete="off"
            maxLength={REASON_MAX}
            required
            value={reason}
            readOnly={saving}
            aria-describedby={`${uid}-reason-hint`}
            onChange={(e) => setReason(e.target.value)}
          />
          <p id={`${uid}-reason-hint`} className="text-xs text-muted-foreground">
            {f.reasonHint}
          </p>
        </div>
        {error && (
          <p role="alert" className="text-sm font-medium text-destructive">
            {formatError(t.errors, locale, error)}
          </p>
        )}
        <DialogFooter>
          <Button type="button" variant="outline" disabled={saving} onClick={onClose}>
            {t.forms.cancel}
          </Button>
          <Button
            type="submit"
            variant={fix.kind === "adjust" ? "default" : "destructive"}
            disabled={!input || saving}
            aria-busy={saving}
          >
            {f[fix.kind].submit}
          </Button>
        </DialogFooter>
      </form>
    </>
  );
}

/**
 * The dialog of the open `fix`, closed when null. It can't be closed while `saving`. The form
 * mounts with each opening, so it always starts empty.
 */
export function FixDialog({ fix, ...form }: Omit<FormProps, "fix"> & { fix: Fix | null }) {
  return (
    <Dialog open={fix !== null} onOpenChange={(open) => !open && !form.saving && form.onClose()}>
      <DialogContent>{fix && <FixForm fix={fix} {...form} />}</DialogContent>
    </Dialog>
  );
}
