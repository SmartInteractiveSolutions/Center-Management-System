"use client";

import { useCallback, useState, useTransition } from "react";
import { deleteTeacherAction, setTeacherActiveAction } from "@/app/[lang]/(admin)/admin/teachers/actions";
import { ConfirmDialog } from "@/components/forms/ConfirmDialog";
import { useResultToast } from "@/components/forms/useResultToast";
import { TeacherForm, type SubjectOption } from "@/components/teachers/TeacherForm";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useI18n } from "@/i18n/I18nProvider";
import { localName } from "@/i18n/local-name";
import type { ActionResult } from "@/lib/action-result";
import type { AreaRights } from "@/lib/permissions";
import type { TeacherRow } from "@/server/setup/teachers";

/** Up to two initials from the first letters of the first two words. */
function initialsOf(name: string): string {
  return name
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((w) => Array.from(w)[0] ?? "")
    .join("");
}

function Avatar({ teacher, name }: { teacher: TeacherRow; name: string }) {
  if (teacher.hasPhoto) {
    return (
      // eslint-disable-next-line @next/next/no-img-element -- a private, no-store route; next/image would cache it
      <img
        src={`/api/teacher-photos/${teacher.id}`}
        alt=""
        width={56}
        height={56}
        className="size-14 shrink-0 rounded-full object-cover"
      />
    );
  }
  return (
    <span
      aria-hidden
      className="flex size-14 shrink-0 items-center justify-center rounded-full bg-muted text-lg font-bold text-muted-foreground"
    >
      <bdi>{initialsOf(name)}</bdi>
    </span>
  );
}

/** The teachers of the chosen branch (or all branches): cards, add/edit dialog, activate, delete confirm. */
export function TeachersManager({
  teachers,
  subjects,
  canAdd,
  addCenterId,
  rights,
}: {
  teachers: TeacherRow[];
  subjects: SubjectOption[];
  canAdd: boolean;
  addCenterId: string | null;
  rights: AreaRights;
}) {
  const { t, locale } = useI18n();
  const s = t.teachers;
  const [editing, setEditing] = useState<TeacherRow | null>(null);
  const [adding, setAdding] = useState(false);
  const [result, setResult] = useState<ActionResult | null>(null);
  const [pending, start] = useTransition();
  useResultToast(result);
  const closeEdit = useCallback(() => setEditing(null), []);
  const closeAdd = useCallback(() => setAdding(false), []);

  const toggleActive = (teacher: TeacherRow) =>
    start(async () => setResult(await setTeacherActiveAction(teacher.id, !teacher.active)));
  const remove = (id: string) => start(async () => setResult(await deleteTeacherAction(id)));
  const [before, after = ""] = s.deleteBody.split("{name}");
  const subjectsOf = (centerId: string | null) => subjects.filter((x) => x.centerId === centerId);

  return (
    <section aria-labelledby="teachers-heading" className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 id="teachers-heading" className="text-2xl font-black">
          {s.title}
        </h1>
        {canAdd && rights.add && <Button onClick={() => setAdding(true)}>{s.add}</Button>}
      </div>

      {!canAdd && rights.add && <p className="rounded-xl bg-muted p-4 text-sm text-muted-foreground">{s.chooseBranch}</p>}

      {teachers.length === 0 ? (
        <p className="text-sm text-muted-foreground">{s.empty}</p>
      ) : (
        <ul className="grid gap-3 md:grid-cols-2">
          {teachers.map((teacher) => {
            const name = localName(teacher, locale);
            const bio = locale === "en" ? teacher.bioEn || teacher.bio : teacher.bio;
            return (
              <li key={teacher.id} className="flex flex-col gap-3 rounded-xl bg-card p-4 ring-1 ring-foreground/10">
                <div className="flex items-start gap-3">
                  <Avatar teacher={teacher} name={name} />
                  <div className="min-w-0 flex-1">
                    <p className="font-bold">
                      <bdi>{name}</bdi>
                    </p>
                    {!canAdd && (
                      <p className="text-sm text-muted-foreground">
                        {s.branch}:{" "}
                        <bdi>{localName({ name: teacher.centerName, nameEn: teacher.centerNameEn }, locale)}</bdi>
                      </p>
                    )}
                    {teacher.phone && (
                      <p dir="ltr" className="text-start text-sm text-muted-foreground">
                        {teacher.phone}
                      </p>
                    )}
                    {bio && (
                      <p className="text-sm text-muted-foreground">
                        <bdi>{bio}</bdi>
                      </p>
                    )}
                  </div>
                </div>

                <div className="flex flex-wrap gap-1.5">
                  {teacher.subjects.map((sub) => (
                    <Badge key={sub.id} variant="outline">
                      <bdi>{localName(sub, locale)}</bdi>
                    </Badge>
                  ))}
                  <Badge variant={teacher.active ? "default" : "secondary"}>
                    {teacher.active ? s.active : s.inactive}
                  </Badge>
                  {teacher.showOnWebsite && <Badge variant="secondary">{s.onWebsite}</Badge>}
                </div>

                <div className="flex flex-wrap gap-2">
                  {rights.edit && (
                    <>
                      <Button
                        variant="outline"
                        size="sm"
                        aria-label={`${s.edit}: ${name}`}
                        onClick={() => setEditing(teacher)}
                      >
                        {s.edit}
                      </Button>
                      <Button
                        variant="outline"
                        size="sm"
                        disabled={pending}
                        aria-label={`${teacher.active ? s.deactivate : s.activate}: ${name}`}
                        onClick={() => toggleActive(teacher)}
                      >
                        {teacher.active ? s.deactivate : s.activate}
                      </Button>
                    </>
                  )}
                  {rights.delete && (
                  <ConfirmDialog
                    title={s.deleteTitle}
                    body={
                      <>
                        {before}
                        <bdi>{name}</bdi>
                        {after}
                      </>
                    }
                    confirmLabel={s.delete}
                    destructive
                    onConfirm={() => remove(teacher.id)}
                  >
                    <Button variant="destructive" size="sm" disabled={pending} aria-label={`${s.delete}: ${name}`}>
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

      <Dialog open={rights.add && adding} onOpenChange={(open) => !open && closeAdd()}>
        <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle>{s.addTitle}</DialogTitle>
            <DialogDescription>{s.addDescription}</DialogDescription>
          </DialogHeader>
          {adding && <TeacherForm teacher={null} subjects={subjectsOf(addCenterId)} onDone={closeAdd} />}
        </DialogContent>
      </Dialog>

      <Dialog open={rights.edit && editing !== null} onOpenChange={(open) => !open && closeEdit()}>
        <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle>{s.editTitle}</DialogTitle>
            <DialogDescription>{s.editDescription}</DialogDescription>
          </DialogHeader>
          {editing !== null && (
            <TeacherForm
              key={editing.id}
              teacher={editing}
              subjects={subjectsOf(editing.centerId)}
              onDone={closeEdit}
            />
          )}
        </DialogContent>
      </Dialog>
    </section>
  );
}
