"use client";

import { useActionState, useId, useState, useTransition } from "react";
import { addGroupPauseAction, deleteGroupPauseAction } from "@/app/[lang]/(admin)/admin/groups/actions";
import { ConfirmDialog } from "@/components/forms/ConfirmDialog";
import { FieldError, fieldErrorId } from "@/components/forms/FieldError";
import { SubmitButton } from "@/components/forms/SubmitButton";
import { useResultToast } from "@/components/forms/useResultToast";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { formatMonth } from "@/i18n/format";
import { useI18n } from "@/i18n/I18nProvider";
import { interpolate } from "@/i18n/interpolate";
import type { ActionResult } from "@/lib/action-result";

export type PauseRow = { id: string; fromMonth: string; toMonth: string; reason: string | null };

const REASON_MAX = 80;
const EMPTY = { fromMonth: "", toMonth: "", reason: "" };

function AddPauseForm({ groupId }: { groupId: string }) {
  const { t } = useI18n();
  const s = t.groups;
  const uid = useId();
  // Controlled, so a failed save keeps what was typed; a saved pause clears the form.
  const [values, setValues] = useState(EMPTY);
  const [state, formAction] = useActionState<ActionResult<unknown> | null, FormData>(async (prev, form) => {
    const result = await addGroupPauseAction(groupId, prev, form);
    if (result.ok) setValues(EMPTY);
    return result;
  }, null);
  useResultToast(state);
  const err = (name: string) => !!state && !state.ok && !!state.fieldErrors?.[name];
  const aria = (name: string) => ({
    "aria-invalid": err(name) || undefined,
    "aria-describedby": err(name) ? fieldErrorId(name) : undefined,
  });

  return (
    <form action={formAction} className="grid gap-3 sm:grid-cols-2">
      <div className="flex flex-col gap-1.5">
        <Label htmlFor={`${uid}-from`}>{s.pauseFrom}</Label>
        <Input
          id={`${uid}-from`}
          name="fromMonth"
          type="month"
          required
          dir="ltr"
          className="text-start"
          value={values.fromMonth}
          onChange={(e) => setValues((v) => ({ ...v, fromMonth: e.target.value }))}
          {...aria("fromMonth")}
        />
        <FieldError result={state} name="fromMonth" />
      </div>
      <div className="flex flex-col gap-1.5">
        <Label htmlFor={`${uid}-to`}>{s.pauseTo}</Label>
        <Input
          id={`${uid}-to`}
          name="toMonth"
          type="month"
          required
          dir="ltr"
          className="text-start"
          value={values.toMonth}
          onChange={(e) => setValues((v) => ({ ...v, toMonth: e.target.value }))}
          {...aria("toMonth")}
        />
        <FieldError result={state} name="toMonth" />
      </div>
      <div className="flex flex-col gap-1.5 sm:col-span-2">
        <Label htmlFor={`${uid}-reason`}>{s.pauseReason}</Label>
        <Input
          id={`${uid}-reason`}
          name="reason"
          maxLength={REASON_MAX}
          autoComplete="off"
          value={values.reason}
          onChange={(e) => setValues((v) => ({ ...v, reason: e.target.value }))}
          {...aria("reason")}
        />
        <FieldError result={state} name="reason" />
      </div>
      <div className="sm:col-span-2">
        <SubmitButton>{s.pauseAdd}</SubmitButton>
      </div>
    </form>
  );
}

/** A group's pauses as month ranges. Adding and deleting are shown only to those who manage groups. */
export function PausesPanel({
  groupId,
  pauses,
  canManage,
}: {
  groupId: string;
  pauses: PauseRow[];
  canManage: boolean;
}) {
  const { t, locale } = useI18n();
  const s = t.groups;
  const [result, setResult] = useState<ActionResult | null>(null);
  const [pending, start] = useTransition();
  useResultToast(result);
  const remove = (id: string) => start(async () => setResult(await deleteGroupPauseAction(id)));
  const rangeOf = (p: PauseRow) =>
    p.fromMonth === p.toMonth
      ? formatMonth(p.fromMonth, locale)
      : interpolate(s.pauseRange, { from: formatMonth(p.fromMonth, locale), to: formatMonth(p.toMonth, locale) });
  const [before, after = ""] = s.pauseDeleteBody.split("{range}");

  return (
    <section aria-labelledby="pauses-heading" className="flex flex-col gap-4 rounded-xl bg-card p-4 ring-1 ring-foreground/10">
      <div>
        <h2 id="pauses-heading" className="text-lg font-bold">
          {s.pausesTitle}
        </h2>
        <p className="text-sm text-muted-foreground">{s.pausesDescription}</p>
      </div>

      {pauses.length === 0 ? (
        <p className="text-sm text-muted-foreground">{s.noPauses}</p>
      ) : (
        <ul className="flex flex-col gap-2">
          {pauses.map((p) => (
            <li key={p.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-muted/50 px-3 py-2">
              <div className="min-w-0">
                <p className="text-sm font-medium">{rangeOf(p)}</p>
                {p.reason && (
                  <p className="text-sm text-muted-foreground">
                    <bdi>{p.reason}</bdi>
                  </p>
                )}
              </div>
              {canManage && (
                <ConfirmDialog
                  title={s.pauseDeleteTitle}
                  body={
                    <>
                      {before}
                      <bdi>{rangeOf(p)}</bdi>
                      {after}
                    </>
                  }
                  confirmLabel={s.pauseDelete}
                  destructive
                  onConfirm={() => remove(p.id)}
                >
                  <Button variant="destructive" size="sm" disabled={pending} aria-label={`${s.pauseDelete}: ${rangeOf(p)}`}>
                    {s.pauseDelete}
                  </Button>
                </ConfirmDialog>
              )}
            </li>
          ))}
        </ul>
      )}

      {canManage && <AddPauseForm groupId={groupId} />}
    </section>
  );
}
