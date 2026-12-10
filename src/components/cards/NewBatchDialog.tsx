"use client";

import { useActionState, useEffect, useId, useState } from "react";
import { createCardBatchAction } from "@/app/[lang]/(admin)/admin/cards/actions";
import { FormField } from "@/components/forms/FormField";
import { SubmitButton } from "@/components/forms/SubmitButton";
import { useResultToast } from "@/components/forms/useResultToast";
import { Button } from "@/components/ui/button";
import { DialogClose, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { useI18n } from "@/i18n/I18nProvider";
import { interpolate } from "@/i18n/interpolate";
import type { ActionResult } from "@/lib/action-result";

type Created = { id: string; firstCode: string; lastCode: string };

/**
 * The body of the «دفعة جديدة» popup, rendered inside `DialogContent`: a count and an
 * optional note for the switcher's branch. `onDone` runs after the batch is created.
 */
export function NewBatchDialog({ onDone }: { onDone: () => void }) {
  const { t } = useI18n();
  const s = t.cards;
  const uid = useId();
  const [state, formAction] = useActionState<ActionResult<Created> | null, FormData>(createCardBatchAction, null);
  useResultToast(
    state,
    state?.ok ? interpolate(s.created, { first: state.data.firstCode, last: state.data.lastCode }) : undefined,
  );
  useEffect(() => {
    if (state?.ok) onDone();
  }, [state, onDone]);

  // Controlled, so a failed save keeps what was typed (React resets uncontrolled forms after an action).
  const [count, setCount] = useState("");
  const [note, setNote] = useState("");

  return (
    <>
      <DialogHeader>
        <DialogTitle>{s.addTitle}</DialogTitle>
        <DialogDescription>{s.addDescription}</DialogDescription>
      </DialogHeader>
      <form action={formAction} className="grid gap-4">
        <FormField id={`${uid}-count`} name="count" label={s.count} hint={s.countHint} result={state}>
          {(aria) => (
            <Input
              id={`${uid}-count`}
              name="count"
              value={count}
              onChange={(e) => setCount(e.target.value)}
              required
              inputMode="numeric"
              maxLength={6}
              autoComplete="off"
              {...aria}
            />
          )}
        </FormField>
        <FormField
          id={`${uid}-note`}
          name="note"
          label={`${s.note} (${s.optional})`}
          hint={s.noteHint}
          result={state}
        >
          {(aria) => (
            <Input
              id={`${uid}-note`}
              name="note"
              value={note}
              onChange={(e) => setNote(e.target.value)}
              maxLength={60}
              dir="auto"
              autoComplete="off"
              {...aria}
            />
          )}
        </FormField>
        <DialogFooter>
          <DialogClose asChild>
            <Button type="button" variant="outline">
              {t.forms.cancel}
            </Button>
          </DialogClose>
          <SubmitButton>{s.create}</SubmitButton>
        </DialogFooter>
      </form>
    </>
  );
}
