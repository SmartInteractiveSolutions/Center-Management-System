"use client";

import { useCallback, useState, useTransition } from "react";
import { PlusIcon } from "lucide-react";
import { deletePermissionSetAction } from "@/app/[lang]/(admin)/admin/permission-sets/actions";
import { ConfirmDialog } from "@/components/forms/ConfirmDialog";
import { useResultToast } from "@/components/forms/useResultToast";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { formatNumber } from "@/i18n/format";
import { useI18n } from "@/i18n/I18nProvider";
import { interpolate } from "@/i18n/interpolate";
import { localName } from "@/i18n/local-name";
import type { ActionResult } from "@/lib/action-result";
import type { PermissionSetRow } from "@/server/permission-sets";
import { PermissionSetDialog } from "./PermissionSetDialog";

type Mode = "create" | "edit" | "view";

/**
 * The «صلاحيات» list: each set's name, scope and holders, with edit and delete where the
 * viewer may change it (view otherwise), and the popup that creates, edits or shows a set.
 */
export function PermissionSetsManager({
  sets,
  branch,
  canChooseAll,
}: {
  sets: PermissionSetRow[];
  branch: { name: string; nameEn: string | null } | null;
  canChooseAll: boolean;
}) {
  const { t, locale } = useI18n();
  const s = t.permissionSets;
  const [open, setOpen] = useState(false);
  // What the popup shows; kept while it animates closed. `n` remounts the form on each opening.
  const [shown, setShown] = useState<{ mode: Mode; set: PermissionSetRow | null; n: number }>({
    mode: "create",
    set: null,
    n: 0,
  });
  const openDialog = (mode: Mode, set: PermissionSetRow | null) => {
    setShown((prev) => ({ mode, set, n: prev.n + 1 }));
    setOpen(true);
  };
  const closeDialog = useCallback(() => setOpen(false), []);
  const [result, setResult] = useState<ActionResult | null>(null);
  const [pending, start] = useTransition();
  useResultToast(result);

  const remove = (id: string) => start(async () => setResult(await deletePermissionSetAction(id)));
  const [before, after = ""] = s.deleteBody.split("{name}");

  return (
    <section aria-labelledby="permission-sets-heading" className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 id="permission-sets-heading" className="text-2xl font-black">
          {s.title}
        </h1>
        <Button onClick={() => openDialog("create", null)}>
          <PlusIcon aria-hidden />
          {s.add}
        </Button>
      </div>

      {sets.length === 0 ? (
        <p className="text-sm text-muted-foreground">{s.empty}</p>
      ) : (
        <ul className="grid gap-3">
          {sets.map((set) => {
            const name = localName(set, locale);
            const scopeName =
              set.centerId === null || set.centerName === null
                ? s.allBranches
                : localName({ name: set.centerName, nameEn: set.centerNameEn }, locale);
            return (
              <li
                key={set.id}
                className="flex flex-wrap items-center justify-between gap-3 rounded-xl bg-card p-4 ring-1 ring-foreground/10"
              >
                <div className="min-w-0">
                  <p className="font-bold">
                    <bdi>{name}</bdi>
                  </p>
                  <p className="mt-1 flex flex-wrap gap-x-3 text-sm text-muted-foreground">
                    <span>
                      {s.scope}: <bdi>{scopeName}</bdi>
                    </span>
                    <span>{interpolate(s.holdersCount, { count: formatNumber(set.holders, locale) })}</span>
                  </p>
                </div>
                <div className="flex flex-wrap gap-2">
                  {set.editable ? (
                    <>
                      <Button
                        variant="outline"
                        size="sm"
                        aria-label={`${s.edit}: ${name}`}
                        onClick={() => openDialog("edit", set)}
                      >
                        {s.edit}
                      </Button>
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
                        onConfirm={() => remove(set.id)}
                      >
                        <Button variant="destructive" size="sm" disabled={pending} aria-label={`${s.delete}: ${name}`}>
                          {s.delete}
                        </Button>
                      </ConfirmDialog>
                    </>
                  ) : (
                    <Button
                      variant="outline"
                      size="sm"
                      aria-label={`${s.view}: ${name}`}
                      onClick={() => openDialog("view", set)}
                    >
                      {s.view}
                    </Button>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      )}

      <Dialog open={open} onOpenChange={(next) => !next && closeDialog()}>
        <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-2xl">
          <PermissionSetDialog
            key={shown.n}
            set={shown.set}
            mode={shown.mode}
            branch={branch}
            canChooseAll={canChooseAll}
            onDone={closeDialog}
          />
        </DialogContent>
      </Dialog>
    </section>
  );
}
