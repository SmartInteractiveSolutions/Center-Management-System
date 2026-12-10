"use client";

import { useActionState, useEffect, useId, useState, type ReactNode } from "react";
import { updateStudentAction } from "@/app/[lang]/(admin)/admin/students/[id]/actions";
import { FormField, hasFieldError, selectClass } from "@/components/forms/FormField";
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
import { Textarea } from "@/components/ui/textarea";
import { fill } from "@/i18n/fill";
import { useI18n } from "@/i18n/I18nProvider";
import { localName } from "@/i18n/local-name";
import type { ActionResult } from "@/lib/action-result";
import type { LevelOption, StudentDetail } from "@/server/students/student-reads";
import { ParentPhoneLookup, useParentLookup } from "./ParentPhoneLookup";

// «تعديل» on the profile: the student's details and parent, as in the «طالب جديد» popup but
// filled in. The ID never changes. The parent stays linked until its phone is changed; a new
// phone finds that family (to link) or makes a new one, as at registration.

const EXTRA_FIELDS = ["gender", "phone", "school", "address", "notes"] as const;

function required(label: string): ReactNode {
  return (
    <>
      {label} <span aria-hidden className="text-destructive">*</span>
    </>
  );
}

function EditForm({ student, levels, onDone }: { student: StudentDetail; levels: LevelOption[]; onDone: () => void }) {
  const { t, locale } = useI18n();
  const s = t.students;
  const uid = useId();
  const [state, formAction] = useActionState<ActionResult | null, FormData>(
    (prev, form) => updateStudentAction(student.id, prev, form),
    null,
  );
  useResultToast(state);
  useEffect(() => {
    if (state?.ok) onDone();
  }, [state, onDone]);

  const [values, setValues] = useState({
    fullName: student.fullName,
    levelId: student.levelId,
    gender: student.gender ?? "",
    phone: student.phone ?? "",
    school: student.school ?? "",
    address: student.address ?? "",
    notes: student.notes ?? "",
  });
  const set = (k: keyof typeof values) => (v: string) => setValues((p) => ({ ...p, [k]: v }));
  const [parentPhone, setParentPhone] = useState(student.parent.phone);
  const [parentName, setParentName] = useState("");
  const [linkedId, setLinkedId] = useState<string | null>(student.parent.id);
  const parentLookup = useParentLookup(parentPhone);
  const needsLink = parentLookup.kind === "found" && linkedId !== parentLookup.parent.id;
  const extrasRefused = EXTRA_FIELDS.some((f) => hasFieldError(state, f));
  const hasExtras = EXTRA_FIELDS.some((f) => values[f] !== "");

  return (
    <form action={formAction} className="grid gap-4">
      <div className="grid gap-4 sm:grid-cols-2">
        <FormField id={`${uid}-name`} name="fullName" label={required(s.fullName)} result={state}>
          {(aria) => (
            <Input
              id={`${uid}-name`}
              name="fullName"
              required
              maxLength={80}
              autoComplete="off"
              value={values.fullName}
              onChange={(e) => set("fullName")(e.target.value)}
              {...aria}
            />
          )}
        </FormField>
        <FormField id={`${uid}-level`} name="levelId" label={required(s.level)} result={state}>
          {(aria) => (
            <select
              id={`${uid}-level`}
              name="levelId"
              required
              className={selectClass}
              value={values.levelId}
              onChange={(e) => set("levelId")(e.target.value)}
              {...aria}
            >
              {levels.map((l) => (
                <option key={l.id} value={l.id}>
                  {localName(l, locale)}
                </option>
              ))}
            </select>
          )}
        </FormField>
      </div>

      <ParentPhoneLookup
        id={uid}
        phone={parentPhone}
        onPhoneChange={(v) => {
          setParentPhone(v);
          setLinkedId(v === student.parent.phone ? student.parent.id : null);
        }}
        lookup={parentLookup}
        linkedId={linkedId}
        onLink={setLinkedId}
        parentName={parentName}
        onParentNameChange={setParentName}
        result={state}
      />

      <details open={extrasRefused || hasExtras || undefined} className="rounded-lg bg-muted/40 px-3 py-2">
        <summary className="cursor-pointer text-sm font-medium">
          {s.extras} <span className="font-normal text-muted-foreground">({s.extrasHint})</span>
        </summary>
        <div className="mt-3 grid gap-4 sm:grid-cols-2">
          <FormField id={`${uid}-gender`} name="gender" label={s.gender} result={state}>
            {(aria) => (
              <select
                id={`${uid}-gender`}
                name="gender"
                className={selectClass}
                value={values.gender}
                onChange={(e) => set("gender")(e.target.value)}
                {...aria}
              >
                <option value="">{s.genderUnset}</option>
                <option value="male">{s.male}</option>
                <option value="female">{s.female}</option>
              </select>
            )}
          </FormField>
          <FormField id={`${uid}-phone`} name="phone" label={`${s.studentPhone} (${s.optional})`} result={state}>
            {(aria) => (
              <Input
                id={`${uid}-phone`}
                name="phone"
                type="tel"
                inputMode="tel"
                dir="ltr"
                className="text-start"
                maxLength={20}
                autoComplete="off"
                value={values.phone}
                onChange={(e) => set("phone")(e.target.value)}
                {...aria}
              />
            )}
          </FormField>
          <FormField id={`${uid}-school`} name="school" label={`${s.school} (${s.optional})`} result={state}>
            {(aria) => (
              <Input
                id={`${uid}-school`}
                name="school"
                maxLength={80}
                autoComplete="off"
                value={values.school}
                onChange={(e) => set("school")(e.target.value)}
                {...aria}
              />
            )}
          </FormField>
          <FormField id={`${uid}-address`} name="address" label={`${s.address} (${s.optional})`} result={state}>
            {(aria) => (
              <Input
                id={`${uid}-address`}
                name="address"
                maxLength={160}
                autoComplete="off"
                value={values.address}
                onChange={(e) => set("address")(e.target.value)}
                {...aria}
              />
            )}
          </FormField>
          <div className="sm:col-span-2">
            <FormField id={`${uid}-notes`} name="notes" label={`${s.notes} (${s.optional})`} result={state}>
              {(aria) => (
                <Textarea
                  id={`${uid}-notes`}
                  name="notes"
                  maxLength={500}
                  rows={3}
                  value={values.notes}
                  onChange={(e) => set("notes")(e.target.value)}
                  {...aria}
                />
              )}
            </FormField>
          </div>
        </div>
      </details>

      <DialogFooter>
        <DialogClose asChild>
          <Button type="button" variant="outline">
            {t.forms.cancel}
          </Button>
        </DialogClose>
        <SubmitButton disabled={needsLink}>{s.save}</SubmitButton>
      </DialogFooter>
    </form>
  );
}

/** The «تعديل» popup. Its form mounts afresh on each opening, so it shows what is saved now. */
export function StudentEditDialog({
  student,
  levels,
  open,
  onOpenChange,
}: {
  student: StudentDetail;
  levels: LevelOption[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { t } = useI18n();
  const s = t.students;
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>{s.editTitle}</DialogTitle>
          <DialogDescription>{fill(s.editDescription, { code: <bdi>{student.code}</bdi> })}</DialogDescription>
        </DialogHeader>
        {open && <EditForm student={student} levels={levels} onDone={() => onOpenChange(false)} />}
      </DialogContent>
    </Dialog>
  );
}
