"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { toast } from "sonner";
import { deleteExamAction } from "@/app/[lang]/(admin)/admin/exams/actions";
import { ConfirmDialog } from "@/components/forms/ConfirmDialog";
import { Button } from "@/components/ui/button";
import { localizePath } from "@/i18n/config";
import { fill } from "@/i18n/fill";
import { formatNumber } from "@/i18n/format";
import { formatError } from "@/i18n/format-error";
import { useI18n } from "@/i18n/I18nProvider";
import { settledAction } from "@/lib/latest-request";

/** «امسح الامتحان»: asks first, says how many results go with it, then returns to the list. */
export function DeleteExam({ id, title, results }: { id: string; title: string; results: number }) {
  const { t, locale } = useI18n();
  const e = t.exams.remove;
  const router = useRouter();
  const [busy, setBusy] = useState(false);

  const remove = async () => {
    setBusy(true);
    const res = await settledAction(() => deleteExamAction(id));
    if (res.ok) {
      toast.success(e.done);
      router.replace(localizePath(locale, "/admin/exams"));
      return;
    }
    setBusy(false);
    toast.error(formatError(t.errors, locale, res.error));
  };

  return (
    <ConfirmDialog
      title={e.title}
      body={fill(e.body, { title: <bdi>{title}</bdi>, count: formatNumber(results, locale) })}
      confirmLabel={e.confirm}
      destructive
      onConfirm={() => void remove()}
    >
      <Button type="button" variant="destructive" disabled={busy} aria-busy={busy}>
        {e.action}
      </Button>
    </ConfirmDialog>
  );
}
