"use client";

import { useActionState, useCallback, useEffect, useId, useState, useTransition } from "react";
import {
  createLevelAction,
  createSubjectAction,
  deleteLevelAction,
  deleteSubjectAction,
  updateLevelAction,
  updateSubjectAction,
} from "@/app/[lang]/(admin)/admin/settings/actions";
import { ConfirmDialog } from "@/components/forms/ConfirmDialog";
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
import { useI18n } from "@/i18n/I18nProvider";
import { localName } from "@/i18n/local-name";
import type { ActionResult } from "@/lib/action-result";
import type { AreaRights } from "@/lib/permissions";
import type { LevelRow } from "@/server/setup/levels";
import type { SubjectRow } from "@/server/setup/subjects";

type Kind = "levels" | "subjects";
type Item = LevelRow | SubjectRow;
type Values = { name: string; nameEn: string; sortOrder: string };

const ACTIONS = {
  levels: { create: createLevelAction, update: updateLevelAction, remove: deleteLevelAction },
  subjects: { create: createSubjectAction, update: updateSubjectAction, remove: deleteSubjectAction },
} as const;

function Field({
  id,
  name,
  label,
  hint,
  result,
  value,
  onChange,
  required = false,
  maxLength,
  inputMode,
}: {
  id: string;
  name: keyof Values;
  label: string;
  hint?: string;
  result: ActionResult<unknown> | null;
  value: string;
  onChange: (v: string) => void;
  required?: boolean;
  maxLength?: number;
  inputMode?: "numeric";
}) {
  const hasError = !!result && !result.ok && !!result.fieldErrors?.[name];
  const describedBy = [hasError ? fieldErrorId(name) : null, hint ? `${id}-hint` : null]
    .filter(Boolean)
    .join(" ");
  return (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor={id}>{label}</Label>
      <Input
        id={id}
        name={name}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        required={required}
        maxLength={maxLength}
        inputMode={inputMode}
        aria-invalid={hasError || undefined}
        aria-describedby={describedBy || undefined}
        autoComplete="off"
      />
      {hint && (
        <p id={`${id}-hint`} className="text-xs text-muted-foreground">
          {hint}
        </p>
      )}
      <FieldError result={result} name={name} />
    </div>
  );
}

/** Add (no `item`) or edit a level or subject. `onDone` runs after a successful save. */
function ItemForm({
  kind,
  item,
  onDone,
  inline = false,
}: {
  kind: Kind;
  item: Item | null;
  onDone: () => void;
  inline?: boolean;
}) {
  const { t } = useI18n();
  const s = t.settings;
  const uid = useId();
  const action = item ? ACTIONS[kind].update.bind(null, item.id) : ACTIONS[kind].create;
  const [state, formAction] = useActionState<ActionResult<unknown> | null, FormData>(action, null);
  useResultToast(state);
  useEffect(() => {
    if (state?.ok) onDone();
  }, [state, onDone]);

  // Controlled, so a failed save keeps what was typed (React resets uncontrolled forms after an action).
  const [values, setValues] = useState<Values>({
    name: item?.name ?? "",
    nameEn: item?.nameEn ?? "",
    sortOrder: item && "sortOrder" in item ? String(item.sortOrder) : "0",
  });
  const bind = (name: keyof Values) => ({
    id: `${uid}-${name}`,
    name,
    value: values[name],
    result: state,
    onChange: (v: string) => setValues((prev) => ({ ...prev, [name]: v })),
  });

  return (
    <form action={formAction} className={inline ? "grid gap-4 sm:grid-cols-2" : "grid gap-4"}>
      <Field {...bind("name")} label={s.name} required maxLength={80} />
      <Field {...bind("nameEn")} label={`${s.nameEn} (${s.optional})`} maxLength={80} />
      {kind === "levels" && (
        <Field {...bind("sortOrder")} label={s.sortOrder} hint={s.sortOrderHint} inputMode="numeric" maxLength={3} />
      )}
      {inline ? (
        <div className="flex items-end sm:col-span-2">
          <SubmitButton>{s.add}</SubmitButton>
        </div>
      ) : (
        <DialogFooter>
          <DialogClose asChild>
            <Button type="button" variant="outline">
              {t.forms.cancel}
            </Button>
          </DialogClose>
          <SubmitButton>{s.save}</SubmitButton>
        </DialogFooter>
      )}
    </form>
  );
}

/** The levels or the subjects of the chosen branch: list, inline add, edit dialog, delete confirm. */
export function NamedItemsManager({
  kind,
  items,
  canAdd,
  rights,
}: {
  kind: Kind;
  items: Item[];
  canAdd: boolean;
  rights: AreaRights;
}) {
  const { t, locale } = useI18n();
  const s = t.settings;
  const copy = s[kind];
  const [editing, setEditing] = useState<Item | null>(null);
  // Bumped after a successful add so the inline form remounts empty.
  const [addKey, setAddKey] = useState(0);
  const [result, setResult] = useState<ActionResult | null>(null);
  const [pending, start] = useTransition();
  useResultToast(result);
  const closeEdit = useCallback(() => setEditing(null), []);
  const resetAdd = useCallback(() => setAddKey((k) => k + 1), []);
  const showBranch = !canAdd;

  const remove = (id: string) => start(async () => setResult(await ACTIONS[kind].remove(id)));

  return (
    <section aria-labelledby={`${kind}-heading`} className="flex flex-col gap-4">
      <h2 id={`${kind}-heading`} className="text-xl font-black">
        {copy.title}
      </h2>

      {rights.add &&
        (canAdd ? (
          <div className="rounded-xl bg-card p-4 ring-1 ring-foreground/10">
            <h3 className="mb-3 font-bold">{copy.addTitle}</h3>
            <ItemForm key={addKey} kind={kind} item={null} onDone={resetAdd} inline />
          </div>
        ) : (
          <p className="rounded-xl bg-muted p-4 text-sm text-muted-foreground">{s.chooseBranch}</p>
        ))}

      {items.length === 0 ? (
        <p className="text-sm text-muted-foreground">{copy.empty}</p>
      ) : (
        <ul className="grid gap-3">
          {items.map((item) => {
            const label = localName(item, locale);
            const [before, after = ""] = copy.deleteBody.split("{name}");
            return (
              <li
                key={item.id}
                className="flex flex-wrap items-center justify-between gap-3 rounded-xl bg-card p-4 ring-1 ring-foreground/10"
              >
                <div className="min-w-0">
                  <p className="font-bold">
                    <bdi>{label}</bdi>
                  </p>
                  {showBranch && (
                    <p className="text-sm text-muted-foreground">
                      {s.branch}:{" "}
                      <bdi>{localName({ name: item.centerName, nameEn: item.centerNameEn }, locale)}</bdi>
                    </p>
                  )}
                </div>
                <div className="flex flex-wrap gap-2">
                  {rights.edit && (
                    <Button
                      variant="outline"
                      size="sm"
                      aria-label={`${s.edit}: ${label}`}
                      onClick={() => setEditing(item)}
                    >
                      {s.edit}
                    </Button>
                  )}
                  {rights.delete && (
                  <ConfirmDialog
                    title={copy.deleteTitle}
                    body={
                      <>
                        {before}
                        <bdi>{label}</bdi>
                        {after}
                      </>
                    }
                    confirmLabel={s.delete}
                    destructive
                    onConfirm={() => remove(item.id)}
                  >
                    <Button
                      variant="destructive"
                      size="sm"
                      disabled={pending}
                      aria-label={`${s.delete}: ${label}`}
                    >
                      {s.delete}
                    </Button>
                  </ConfirmDialog>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      )}

      <Dialog open={rights.edit && editing !== null} onOpenChange={(open) => !open && closeEdit()}>
        <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>{copy.editTitle}</DialogTitle>
            <DialogDescription>{copy.editDescription}</DialogDescription>
          </DialogHeader>
          {editing !== null && (
            <ItemForm key={editing.id} kind={kind} item={editing} onDone={closeEdit} />
          )}
        </DialogContent>
      </Dialog>
    </section>
  );
}
