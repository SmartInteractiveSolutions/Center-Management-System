"use client";

import { useActionState, useEffect, useId, useState, type FormEvent } from "react";
import { createTeacherAction, updateTeacherAction } from "@/app/[lang]/(admin)/admin/teachers/actions";
import { FieldError, fieldErrorId } from "@/components/forms/FieldError";
import { SubmitButton } from "@/components/forms/SubmitButton";
import { useResultToast } from "@/components/forms/useResultToast";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { DialogClose, DialogFooter } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { formatError } from "@/i18n/format-error";
import { formatNumber } from "@/i18n/format";
import { useI18n } from "@/i18n/I18nProvider";
import { localName } from "@/i18n/local-name";
import type { ActionResult } from "@/lib/action-result";
import { PHOTO_TYPES, precheckPhoto } from "@/lib/image-type";
import type { TeacherRow } from "@/server/setup/teachers";

export type SubjectOption = { id: string; centerId: string; name: string; nameEn: string | null };

const BIO_MAX = 140;
const PHOTO_ACCEPT = PHOTO_TYPES.join(",");

type Values = { name: string; nameEn: string; phone: string; bio: string; bioEn: string };

function TextField({
  id,
  name,
  label,
  value,
  onChange,
  result,
  maxLength,
  required = false,
  ltr = false,
  counter,
  inputMode,
}: {
  id: string;
  name: keyof Values;
  label: string;
  value: string;
  onChange: (v: string) => void;
  result: ActionResult<unknown> | null;
  maxLength: number;
  required?: boolean;
  ltr?: boolean;
  counter?: string;
  inputMode?: "tel";
}) {
  const hasError = !!result && !result.ok && !!result.fieldErrors?.[name];
  const describedBy = [hasError ? fieldErrorId(name) : null, counter ? `${id}-counter` : null]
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
        dir={ltr ? "ltr" : undefined}
        className={ltr ? "text-start" : undefined}
        aria-invalid={hasError || undefined}
        aria-describedby={describedBy || undefined}
        autoComplete="off"
      />
      {counter && (
        <p id={`${id}-counter`} className="text-xs text-muted-foreground">
          {counter}
        </p>
      )}
      <FieldError result={result} name={name} />
    </div>
  );
}

/** Add (no `teacher`) or edit a teacher. `subjects` are the subjects of that teacher's own branch. */
export function TeacherForm({
  teacher,
  subjects,
  onDone,
}: {
  teacher: TeacherRow | null;
  subjects: SubjectOption[];
  onDone: () => void;
}) {
  const { t, locale } = useI18n();
  const s = t.teachers;
  const uid = useId();
  const action = teacher ? updateTeacherAction.bind(null, teacher.id) : createTeacherAction;
  const [state, formAction] = useActionState<ActionResult<unknown> | null, FormData>(action, null);
  useResultToast(state);
  useEffect(() => {
    if (state?.ok) onDone();
  }, [state, onDone]);

  // Controlled, so a failed save keeps what was typed (React resets uncontrolled forms after an action).
  const [values, setValues] = useState<Values>({
    name: teacher?.name ?? "",
    nameEn: teacher?.nameEn ?? "",
    phone: teacher?.phone ?? "",
    bio: teacher?.bio ?? "",
    bioEn: teacher?.bioEn ?? "",
  });
  const [subjectIds, setSubjectIds] = useState<string[]>(teacher?.subjects.map((x) => x.id) ?? []);
  const [showOnWebsite, setShowOnWebsite] = useState(teacher?.showOnWebsite ?? false);
  const [removePhoto, setRemovePhoto] = useState(false);
  // A picked file the form can already tell is too big or the wrong type. It is never sent:
  // over the server's body limit the request would fail with the error screen instead.
  const [photoPrecheck, setPhotoPrecheck] = useState<"photoSize" | "photoType" | null>(null);
  const onSubmit = (e: FormEvent<HTMLFormElement>) => {
    if (photoPrecheck) e.preventDefault();
  };

  const bind = (name: keyof Values) => ({
    id: `${uid}-${name}`,
    name,
    value: values[name],
    result: state,
    onChange: (v: string) => setValues((prev) => ({ ...prev, [name]: v })),
  });
  const counter = (v: string) =>
    s.bioCounter.replace("{count}", formatNumber(v.length, locale)).replace("{max}", formatNumber(BIO_MAX, locale));
  const toggleSubject = (id: string, on: boolean) =>
    setSubjectIds((prev) => (on ? [...prev, id] : prev.filter((x) => x !== id)));
  const subjectsError = !!state && !state.ok && !!state.fieldErrors?.subjectIds;
  const photoError = (!!state && !state.ok && !!state.fieldErrors?.photo) || photoPrecheck !== null;

  return (
    <form action={formAction} onSubmit={onSubmit} className="grid gap-4">
      <div className="grid gap-4 sm:grid-cols-2">
        <TextField {...bind("name")} label={s.name} maxLength={80} required />
        <TextField {...bind("nameEn")} label={`${s.nameEn} (${s.optional})`} maxLength={80} />
        <TextField {...bind("phone")} label={`${s.phone} (${s.optional})`} maxLength={20} ltr inputMode="tel" />
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        <TextField {...bind("bio")} label={`${s.bio} (${s.optional})`} maxLength={BIO_MAX} counter={counter(values.bio)} />
        <TextField
          {...bind("bioEn")}
          label={`${s.bioEn} (${s.optional})`}
          maxLength={BIO_MAX}
          counter={counter(values.bioEn)}
        />
      </div>

      <fieldset className="flex flex-col gap-2" aria-describedby={subjectsError ? fieldErrorId("subjectIds") : undefined}>
        <legend className="mb-1 text-sm font-medium">{s.subjects}</legend>
        {subjects.length === 0 ? (
          <p className="text-sm text-muted-foreground">{s.noSubjects}</p>
        ) : (
          <div className="grid gap-2 sm:grid-cols-2">
            {subjects.map((sub) => {
              const cid = `${uid}-subject-${sub.id}`;
              return (
                <div key={sub.id} className="flex items-center gap-2">
                  <Checkbox
                    id={cid}
                    checked={subjectIds.includes(sub.id)}
                    onCheckedChange={(v) => toggleSubject(sub.id, v === true)}
                  />
                  <Label htmlFor={cid} className="font-normal">
                    <bdi>{localName(sub, locale)}</bdi>
                  </Label>
                </div>
              );
            })}
          </div>
        )}
        {subjectIds.map((id) => (
          <input key={id} type="hidden" name="subjectIds" value={id} />
        ))}
        <FieldError result={state} name="subjectIds" />
      </fieldset>

      <div className="flex flex-col gap-1.5">
        <div className="flex items-center gap-3">
          <Switch
            id={`${uid}-web`}
            checked={showOnWebsite}
            onCheckedChange={setShowOnWebsite}
            aria-describedby={`${uid}-web-help`}
          />
          <Label htmlFor={`${uid}-web`}>{s.showOnWebsite}</Label>
        </div>
        <input type="hidden" name="showOnWebsite" value={showOnWebsite ? "true" : "false"} />
        <p id={`${uid}-web-help`} className="text-xs text-muted-foreground">
          {s.showOnWebsiteHelp}
        </p>
      </div>

      <div className="flex flex-col gap-1.5">
        <Label htmlFor={`${uid}-photo`}>{s.photo}</Label>
        <Input
          id={`${uid}-photo`}
          name="photo"
          type="file"
          accept={PHOTO_ACCEPT}
          onChange={(e) => {
            const file = e.target.files?.[0];
            setPhotoPrecheck(file ? precheckPhoto(file) : null);
          }}
          aria-invalid={photoError || undefined}
          aria-describedby={[photoError ? fieldErrorId("photo") : null, `${uid}-photo-hint`].filter(Boolean).join(" ")}
        />
        <p id={`${uid}-photo-hint`} className="text-xs text-muted-foreground">
          {s.photoHint}
        </p>
        {photoPrecheck ? (
          <p id={fieldErrorId("photo")} role="alert" className="text-sm text-destructive">
            {formatError(t.errors, locale, { code: photoPrecheck })}
          </p>
        ) : (
          <FieldError result={state} name="photo" />
        )}
        {teacher?.hasPhoto && (
          <div className="flex items-center gap-2">
            <Checkbox
              id={`${uid}-remove`}
              checked={removePhoto}
              onCheckedChange={(v) => setRemovePhoto(v === true)}
            />
            <Label htmlFor={`${uid}-remove`} className="font-normal">
              {s.removePhoto}
            </Label>
            <input type="hidden" name="removePhoto" value={removePhoto ? "true" : "false"} />
          </div>
        )}
      </div>

      <DialogFooter>
        <DialogClose asChild>
          <Button type="button" variant="outline">
            {t.forms.cancel}
          </Button>
        </DialogClose>
        <SubmitButton>{s.save}</SubmitButton>
      </DialogFooter>
    </form>
  );
}
