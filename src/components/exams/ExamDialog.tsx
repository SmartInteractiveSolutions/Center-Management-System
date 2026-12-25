"use client";

import { PlusIcon } from "lucide-react";
import { useRouter } from "next/navigation";
import { useId, useRef, useState, type FormEvent } from "react";
import { toast } from "sonner";
import { createExamAction, updateExamAction } from "@/app/[lang]/(admin)/admin/exams/actions";
import { FormField, selectClass } from "@/components/forms/FormField";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { localizePath } from "@/i18n/config";
import { formatError } from "@/i18n/format-error";
import { useI18n } from "@/i18n/I18nProvider";
import type { ActionResult } from "@/lib/action-result";
import { parseScore } from "@/lib/exams/score";
import { groupDisplayName } from "@/lib/group-name";
import { settledAction } from "@/lib/latest-request";
import type { GroupNameParts } from "@/server/students/enrollments";

type Values = { title: string; date: string; maxScore: string; groupId: string };
type Editing = { id: string; title: string; date: string; maxScore: number };

/**
 * «امتحان جديد», which goes to the new exam's sheet, or «عدّل» with `editing`. `groups` are the
 * groups to choose from; one given alone is already chosen (the group's own page).
 */
export function ExamDialog({
  groups = [],
  today,
  editing = null,
}: {
  groups?: { id: string; group: GroupNameParts }[];
  /** `YYYY-MM-DD`, the day a new exam starts with. */
  today: string;
  editing?: Editing | null;
}) {
  const { t, locale } = useI18n();
  const e = t.exams;
  const router = useRouter();
  const uid = useId();
  const initial = (): Values => ({
    title: editing?.title ?? "",
    date: editing?.date ?? today,
    maxScore: editing ? String(editing.maxScore) : "",
    groupId: groups.length === 1 ? groups[0].id : "",
  });
  const [open, setOpen] = useState(false);
  const [v, setV] = useState(initial);
  const [saving, setSaving] = useState(false);
  const [result, setResult] = useState<ActionResult<unknown> | null>(null);
  // Set at once, unlike `saving`: a double click never adds it twice.
  const busy = useRef(false);
  const set = (part: Partial<Values>) => setV((old) => ({ ...old, ...part }));

  const change = (next: boolean) => {
    if (saving) return;
    if (next) {
      setV(initial());
      setResult(null);
    }
    setOpen(next);
  };

  const submit = async (ev: FormEvent) => {
    ev.preventDefault();
    if (busy.current) return;
    busy.current = true;
    setSaving(true);
    try {
      // Not a number reads as 0, which the server refuses on its field.
      const input = { title: v.title, date: v.date, maxScore: parseScore(v.maxScore) ?? 0 };
      const res = await settledAction<{ id: string } | void>(() =>
        editing ? updateExamAction(editing.id, input) : createExamAction({ ...input, groupId: v.groupId }),
      );
      setResult(res);
      if (!res.ok) return;
      setOpen(false);
      toast.success(t.toast.saved);
      if (res.data) router.push(localizePath(locale, `/admin/exams/${res.data.id}`));
    } finally {
      busy.current = false;
      setSaving(false);
    }
  };

  return (
    <>
      <Button type="button" variant={editing ? "outline" : "default"} onClick={() => change(true)}>
        {!editing && <PlusIcon aria-hidden />}
        {editing ? e.edit : e.add}
      </Button>
      <Dialog open={open} onOpenChange={change}>
        <DialogContent className="max-h-[90dvh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{editing ? e.editTitle : e.addTitle}</DialogTitle>
            <DialogDescription>{editing ? e.editBody : e.addBody}</DialogDescription>
          </DialogHeader>
          <form noValidate onSubmit={(ev) => void submit(ev)} className="flex flex-col gap-4">
            {!editing && (
              <FormField id={`${uid}-group`} name="groupId" label={e.group} result={result}>
                {(aria) => (
                  <select
                    id={`${uid}-group`}
                    className={selectClass}
                    value={v.groupId}
                    disabled={saving}
                    onChange={(ev) => set({ groupId: ev.target.value })}
                    {...aria}
                  >
                    <option value="">{e.pickGroup}</option>
                    {groups.map((g) => (
                      <option key={g.id} value={g.id}>
                        {groupDisplayName(g.group, locale)}
                      </option>
                    ))}
                  </select>
                )}
              </FormField>
            )}
            <FormField id={`${uid}-title`} name="title" label={e.title} hint={e.titleHint} result={result}>
              {(aria) => (
                <Input
                  id={`${uid}-title`}
                  dir="auto"
                  maxLength={80}
                  autoComplete="off"
                  value={v.title}
                  readOnly={saving}
                  onChange={(ev) => set({ title: ev.target.value })}
                  {...aria}
                />
              )}
            </FormField>
            <div className="grid gap-4 sm:grid-cols-2">
              <FormField id={`${uid}-date`} name="date" label={e.date} result={result}>
                {(aria) => (
                  <Input
                    id={`${uid}-date`}
                    type="date"
                    dir="ltr"
                    className="text-start"
                    value={v.date}
                    readOnly={saving}
                    onChange={(ev) => set({ date: ev.target.value })}
                    {...aria}
                  />
                )}
              </FormField>
              <FormField id={`${uid}-max`} name="maxScore" label={e.maxScore} result={result}>
                {(aria) => (
                  <Input
                    id={`${uid}-max`}
                    dir="ltr"
                    className="text-start"
                    inputMode="decimal"
                    autoComplete="off"
                    value={v.maxScore}
                    readOnly={saving}
                    onChange={(ev) => set({ maxScore: ev.target.value })}
                    {...aria}
                  />
                )}
              </FormField>
            </div>
            {result && !result.ok && !result.fieldErrors && (
              <p role="alert" className="text-sm font-medium text-destructive">
                {formatError(t.errors, locale, result.error)}
              </p>
            )}
            <DialogFooter>
              <Button type="button" variant="outline" disabled={saving} onClick={() => change(false)}>
                {t.forms.cancel}
              </Button>
              <Button type="submit" disabled={saving} aria-busy={saving}>
                {editing ? e.save : e.create}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </>
  );
}
