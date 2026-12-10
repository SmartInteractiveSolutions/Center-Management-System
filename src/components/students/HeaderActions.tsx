"use client";

import { useState, useTransition, type ReactNode } from "react";
import { EllipsisIcon, PencilIcon } from "lucide-react";
import { toast } from "sonner";
import {
  deleteStudentAction,
  setStudentActiveAction,
} from "@/app/[lang]/(admin)/admin/students/[id]/actions";
import { restoreStudentAction } from "@/app/[lang]/(admin)/admin/students/actions";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { fill } from "@/i18n/fill";
import { formatError } from "@/i18n/format-error";
import { useI18n } from "@/i18n/I18nProvider";
import type { ActionResult } from "@/lib/action-result";
import type { LevelOption, StudentDetail } from "@/server/students/student-reads";
import { StudentEditDialog } from "./StudentEditDialog";
import type { ProfilePermissions } from "./StudentProfile";

// The student profile's header actions: «تعديل» and the ⋯ menu.

type Confirm = "deactivate" | "delete";

/** «تعديل» and the ⋯ menu: deactivate or reactivate, delete, restore, each by permission. */
export function HeaderActions({
  student,
  levels,
  permissions,
}: {
  student: StudentDetail;
  levels: LevelOption[] | null;
  permissions: ProfilePermissions;
}) {
  const { t, locale } = useI18n();
  const s = t.students;
  const [editOpen, setEditOpen] = useState(false);
  const [confirm, setConfirm] = useState<Confirm | null>(null);
  const [pending, start] = useTransition();

  const run = (call: () => Promise<ActionResult>, done: string) =>
    start(async () => {
      const res = await call();
      if (res.ok) toast.success(done);
      else toast.error(formatError(t.errors, locale, res.error));
    });

  const canEdit = permissions.edit && !student.deleted;
  const items: ReactNode[] = [];
  if (canEdit) {
    items.push(
      student.status === "active" ? (
        <DropdownMenuItem key="deactivate" onSelect={() => setConfirm("deactivate")}>
          {s.deactivate}
        </DropdownMenuItem>
      ) : (
        <DropdownMenuItem key="activate" onSelect={() => run(() => setStudentActiveAction(student.id, true), s.activated)}>
          {s.activate}
        </DropdownMenuItem>
      ),
    );
  }
  if (permissions.delete) {
    items.push(
      student.deleted ? (
        <DropdownMenuItem key="restore" onSelect={() => run(() => restoreStudentAction(student.id), s.restored)}>
          {s.restore}
        </DropdownMenuItem>
      ) : (
        <DropdownMenuItem key="delete" variant="destructive" onSelect={() => setConfirm("delete")}>
          {s.delete}
        </DropdownMenuItem>
      ),
    );
  }

  const name = <bdi>{student.fullName}</bdi>;
  const dialog =
    confirm === "deactivate"
      ? {
          title: s.deactivateTitle,
          body: fill(s.deactivateBody, { name }),
          label: s.deactivate,
          act: () => run(() => setStudentActiveAction(student.id, false), s.deactivated),
        }
      : confirm === "delete"
        ? {
            title: s.deleteTitle,
            body: fill(s.deleteBody, { name }),
            label: s.delete,
            act: () => run(() => deleteStudentAction(student.id), s.deletedDone),
          }
        : null;

  return (
    <div className="flex gap-2">
      {canEdit && levels && (
        <>
          <Button variant="outline" onClick={() => setEditOpen(true)}>
            <PencilIcon aria-hidden />
            {s.edit}
          </Button>
          <StudentEditDialog student={student} levels={levels} open={editOpen} onOpenChange={setEditOpen} />
        </>
      )}
      {items.length > 0 && (
        // Not modal: an item opens a confirm dialog, which must not inherit the menu's focus lock.
        <DropdownMenu modal={false}>
          <DropdownMenuTrigger asChild>
            <Button variant="outline" size="icon" aria-label={s.moreActions} disabled={pending}>
              <EllipsisIcon aria-hidden />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">{items}</DropdownMenuContent>
        </DropdownMenu>
      )}
      <AlertDialog open={dialog !== null} onOpenChange={(open) => !open && setConfirm(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{dialog?.title}</AlertDialogTitle>
            <AlertDialogDescription>{dialog?.body}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t.forms.cancel}</AlertDialogCancel>
            <AlertDialogAction variant="destructive" onClick={() => dialog?.act()}>
              {dialog?.label}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
