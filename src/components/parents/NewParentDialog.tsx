"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useActionState, useEffect, useId, useRef, useState } from "react";
import { PlusIcon } from "lucide-react";
import { createParentAction } from "@/app/[lang]/(admin)/admin/parents/actions";
import { FormField } from "@/components/forms/FormField";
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
import { localizePath } from "@/i18n/config";
import { useI18n } from "@/i18n/I18nProvider";
import type { ActionResult } from "@/lib/action-result";

// «ولي أمر جديد» on the Parents page (`parents.add`): a family on its own, outside a student's
// registration. Its phone is read like every parent phone (`+20…`, Arabic digits, dashes); a
// phone another family of the branch holds is refused, with a link to that family.

function NewParentForm({ onDone }: { onDone: () => void }) {
  const { t, locale } = useI18n();
  const s = t.parents;
  const uid = useId();
  const router = useRouter();
  const [state, action] = useActionState<ActionResult<{ id: string }> | null, FormData>(createParentAction, null);
  useResultToast(state, s.added);
  // Once per saved result: the popup's closing re-renders this form while it animates out.
  const handled = useRef<object | null>(null);
  useEffect(() => {
    if (!state?.ok || handled.current === state) return;
    handled.current = state;
    onDone();
    router.push(localizePath(locale, `/admin/parents/${state.data.id}`));
  }, [state, onDone, router, locale]);
  // Controlled, so a refused save keeps what was typed.
  const [values, setValues] = useState({ name: "", phone: "", phone2: "" });
  const set = (k: keyof typeof values) => (v: string) => setValues((p) => ({ ...p, [k]: v }));
  const taken = state && !state.ok ? state.fieldErrors?.phone : undefined;
  const otherId = taken?.code === "parentPhoneTaken" ? taken.params?.parentId : undefined;

  return (
    <form action={action} className="grid gap-4">
      <FormField id={`${uid}-name`} name="name" label={s.name} result={state}>
        {(aria) => (
          <Input
            id={`${uid}-name`}
            name="name"
            required
            maxLength={80}
            autoComplete="off"
            value={values.name}
            onChange={(e) => set("name")(e.target.value)}
            {...aria}
          />
        )}
      </FormField>
      <div className="grid gap-4 sm:grid-cols-2">
        <FormField id={`${uid}-phone`} name="phone" label={s.phone} result={state}>
          {(aria) => (
            <Input
              id={`${uid}-phone`}
              name="phone"
              type="tel"
              inputMode="tel"
              dir="ltr"
              className="text-start"
              required
              maxLength={20}
              autoComplete="off"
              value={values.phone}
              onChange={(e) => set("phone")(e.target.value)}
              {...aria}
            />
          )}
        </FormField>
        <FormField id={`${uid}-phone2`} name="phone2" label={`${s.phone2} (${s.optional})`} result={state}>
          {(aria) => (
            <Input
              id={`${uid}-phone2`}
              name="phone2"
              type="tel"
              inputMode="tel"
              dir="ltr"
              className="text-start"
              maxLength={20}
              autoComplete="off"
              value={values.phone2}
              onChange={(e) => set("phone2")(e.target.value)}
              {...aria}
            />
          )}
        </FormField>
      </div>
      {typeof otherId === "string" && (
        <Link
          href={localizePath(locale, `/admin/parents/${otherId}`)}
          className="w-fit text-sm font-medium underline underline-offset-4"
        >
          {s.openOtherParent}
        </Link>
      )}
      <DialogFooter>
        <DialogClose asChild>
          <Button type="button" variant="outline">
            {t.forms.cancel}
          </Button>
        </DialogClose>
        <SubmitButton>{s.addSubmit}</SubmitButton>
      </DialogFooter>
    </form>
  );
}

/**
 * The «ولي أمر جديد» button and popup. `canWrite` is false in "All branches": the popup then
 * asks for a branch, since a family always belongs to one.
 */
export function NewParentDialog({ canWrite }: { canWrite: boolean }) {
  const { t } = useI18n();
  const s = t.parents;
  // A new key per opening, so the form starts empty each time.
  const [dialog, setDialog] = useState({ open: false, n: 0 });
  const close = () => setDialog((d) => ({ ...d, open: false }));
  return (
    <>
      <Button onClick={() => setDialog((d) => ({ open: true, n: d.n + 1 }))}>
        <PlusIcon aria-hidden />
        {s.add}
      </Button>
      <Dialog open={dialog.open} onOpenChange={(open) => setDialog((d) => ({ ...d, open }))}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>{s.addTitle}</DialogTitle>
            {canWrite && <DialogDescription>{s.addDescription}</DialogDescription>}
          </DialogHeader>
          {canWrite ? (
            <NewParentForm key={dialog.n} onDone={close} />
          ) : (
            <>
              <DialogDescription className="rounded-xl bg-muted p-4">{t.errors.chooseBranch}</DialogDescription>
              <DialogFooter>
                <DialogClose asChild>
                  <Button type="button" variant="outline">
                    {t.forms.close}
                  </Button>
                </DialogClose>
              </DialogFooter>
            </>
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}
