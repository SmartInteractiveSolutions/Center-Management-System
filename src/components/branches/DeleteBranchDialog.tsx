"use client";

import { useActionState, useEffect, useId, useState } from "react";
import { branchCountsAction, deleteBranchAction } from "@/app/[lang]/(admin)/admin/branches/actions";
import { FieldError, fieldErrorId } from "@/components/forms/FieldError";
import { SubmitButton } from "@/components/forms/SubmitButton";
import { useResultToast } from "@/components/forms/useResultToast";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { formatNumber } from "@/i18n/format";
import { useI18n } from "@/i18n/I18nProvider";
import { interpolate } from "@/i18n/interpolate";
import type { ActionResult } from "@/lib/action-result";
import type { BranchRow } from "@/server/branches/branches";
import type { CountKey } from "@/server/branches/registry";

const COUNT_KEYS: readonly CountKey[] = [
  "students",
  "parents",
  "staffAccounts",
  "groups",
  "rooms",
  "teachers",
  "payments",
  "attendance",
];

/** Asks for the branch's counts, then for its name typed back, before deleting it (undoable for 7 days). */
export function DeleteBranchDialog({
  branch,
  onClose,
}: {
  branch: BranchRow | null;
  onClose: () => void;
}) {
  const { t } = useI18n();
  return (
    <Dialog open={branch !== null} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{t.branches.deleteTitle}</DialogTitle>
          <DialogDescription>{t.branches.deleteBody}</DialogDescription>
        </DialogHeader>
        {branch && <DeleteBody key={branch.id} branch={branch} onDone={onClose} />}
      </DialogContent>
    </Dialog>
  );
}

function DeleteBody({ branch, onDone }: { branch: BranchRow; onDone: () => void }) {
  const { t, locale } = useI18n();
  const b = t.branches;
  const uid = useId();
  const [counts, setCounts] = useState<Record<CountKey, number> | "failed" | null>(null);
  const [typed, setTyped] = useState("");
  const [state, formAction] = useActionState<ActionResult<unknown> | null, FormData>(
    deleteBranchAction.bind(null, branch.id),
    null,
  );
  useResultToast(state);

  useEffect(() => {
    let live = true;
    branchCountsAction(branch.id).then(
      (r) => live && setCounts(r.ok ? r.data : "failed"),
      () => live && setCounts("failed"),
    );
    return () => {
      live = false;
    };
  }, [branch.id]);

  useEffect(() => {
    if (state?.ok) onDone();
  }, [state, onDone]);

  // The server compares with the branch's own name, so that is what has to be typed.
  const matches = typed.trim() === branch.name;
  const hasError = !!state && !state.ok && !!state.fieldErrors?.confirmName;

  return (
    <form action={formAction} className="grid gap-4">
      <section aria-labelledby={`${uid}-counts`} className="grid gap-2">
        <h3 id={`${uid}-counts`} className="text-sm font-medium">
          {b.countsIntro}
        </h3>
        {counts === null && (
          <p role="status" className="text-sm text-muted-foreground">
            {b.countsLoading}
          </p>
        )}
        {counts === "failed" && (
          <p role="alert" className="text-sm text-destructive">
            {b.countsFailed}
          </p>
        )}
        {counts !== null && counts !== "failed" && (
          <ul className="grid gap-1 text-sm">
            {COUNT_KEYS.map((k) => (
              <li key={k} className="flex justify-between gap-4 rounded-md bg-muted/50 px-3 py-1.5">
                <span>{b.counts[k]}</span>
                <span className="font-medium tabular-nums">{formatNumber(counts[k], locale)}</span>
              </li>
            ))}
          </ul>
        )}
      </section>
      <div className="flex flex-col gap-1.5">
        <Label htmlFor={`${uid}-confirm`}>{interpolate(b.confirmLabel, { name: branch.name })}</Label>
        <Input
          id={`${uid}-confirm`}
          name="confirmName"
          value={typed}
          onChange={(e) => setTyped(e.target.value)}
          autoComplete="off"
          aria-invalid={hasError || undefined}
          aria-describedby={hasError ? fieldErrorId("confirmName") : undefined}
        />
        <FieldError result={state} name="confirmName" />
      </div>
      <DialogFooter>
        <DialogClose asChild>
          <Button type="button" variant="outline">
            {t.forms.cancel}
          </Button>
        </DialogClose>
        <SubmitButton variant="destructive" disabled={!matches}>
          {b.deleteConfirm}
        </SubmitButton>
      </DialogFooter>
    </form>
  );
}
