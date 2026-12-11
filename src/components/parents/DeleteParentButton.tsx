"use client";

import { useRouter } from "next/navigation";
import { useTransition } from "react";
import { Trash2Icon } from "lucide-react";
import { toast } from "sonner";
import { deleteParentAction } from "@/app/[lang]/(admin)/admin/parents/actions";
import { ConfirmDialog } from "@/components/forms/ConfirmDialog";
import { Button } from "@/components/ui/button";
import { localizePath } from "@/i18n/config";
import { fill } from "@/i18n/fill";
import { formatError } from "@/i18n/format-error";
import { useI18n } from "@/i18n/I18nProvider";

/**
 * «امسح ولي الأمر» on a parent's page (`parents.delete`), after a confirmation. A family that
 * still has students is refused (`parentHasStudents`); a deleted one goes back to the list.
 */
export function DeleteParentButton({ id, name }: { id: string; name: string }) {
  const { t, locale } = useI18n();
  const s = t.parents;
  const router = useRouter();
  const [pending, start] = useTransition();
  const remove = () =>
    start(async () => {
      const res = await deleteParentAction(id);
      if (res.ok) {
        toast.success(s.deletedDone);
        router.push(localizePath(locale, "/admin/parents"));
      } else {
        toast.error(formatError(t.errors, locale, res.error));
      }
    });
  return (
    <ConfirmDialog
      title={s.deleteTitle}
      body={fill(s.deleteBody, { name: <bdi>{name}</bdi> })}
      confirmLabel={s.delete}
      destructive
      onConfirm={remove}
    >
      <Button variant="outline" disabled={pending} aria-busy={pending}>
        <Trash2Icon aria-hidden />
        {s.delete}
      </Button>
    </ConfirmDialog>
  );
}
