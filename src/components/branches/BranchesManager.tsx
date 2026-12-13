"use client";

import { useCallback, useState, useTransition } from "react";
import { PlusIcon } from "lucide-react";
import { setBranchActiveAction } from "@/app/[lang]/(admin)/admin/branches/actions";
import { ConfirmDialog } from "@/components/forms/ConfirmDialog";
import { useResultToast } from "@/components/forms/useResultToast";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useI18n } from "@/i18n/I18nProvider";
import { localName } from "@/i18n/local-name";
import type { ActionResult } from "@/lib/action-result";
import type { BranchRow } from "@/server/branches/branches";
import type { DeletedBranch } from "@/server/branches/deletion";
import type { WhatsAppConnectionView } from "@/server/whatsapp/connections";
import { BranchForm } from "./BranchForm";
import { DeleteBranchDialog } from "./DeleteBranchDialog";
import { DeletedBranches } from "./DeletedBranches";
import { WhatsAppConnectionForm } from "./WhatsAppConnectionForm";

/**
 * The branches list with add, edit, deactivate and delete, and each branch's «واتساب»
 * connection; recently deleted branches sit below. `whatsapp` is keyed by branch id.
 */
export function BranchesManager({
  branches,
  deleted,
  whatsapp = {},
}: {
  branches: BranchRow[];
  deleted: DeletedBranch[];
  whatsapp?: Readonly<Record<string, WhatsAppConnectionView | null>>;
}) {
  const { t, locale } = useI18n();
  const b = t.branches;
  // "new", a branch being edited, or nothing.
  const [form, setForm] = useState<"new" | BranchRow | null>(null);
  // The dialog keeps the heading of the mode it was opened in while it animates closed.
  const [mode, setMode] = useState<"new" | "edit">("new");
  const openForm = (next: "new" | BranchRow) => {
    setMode(next === "new" ? "new" : "edit");
    setForm(next);
  };
  const [deleting, setDeleting] = useState<BranchRow | null>(null);
  const [result, setResult] = useState<ActionResult | null>(null);
  const [pending, start] = useTransition();
  useResultToast(result);
  const closeForm = useCallback(() => setForm(null), []);
  const closeDelete = useCallback(() => setDeleting(null), []);

  const setActive = (id: string, active: boolean) =>
    start(async () => setResult(await setBranchActiveAction(id, active)));

  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-black">{b.title}</h1>
        <Button onClick={() => openForm("new")}>
          <PlusIcon aria-hidden />
          {b.add}
        </Button>
      </div>

      <ul className="grid gap-3">
        {branches.map((branch) => (
          <li
            key={branch.id}
            className="flex flex-wrap items-center justify-between gap-3 rounded-xl bg-card p-4 ring-1 ring-foreground/10"
          >
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <p className="font-bold">{branch.name}</p>
                <Badge variant={branch.active ? "default" : "secondary"}>
                  {branch.active ? b.active : b.inactive}
                </Badge>
              </div>
              {branch.nameEn && (
                <p dir="ltr" className="text-start text-sm text-muted-foreground">
                  {branch.nameEn}
                </p>
              )}
              <p className="mt-1 flex flex-wrap gap-x-3 text-sm text-muted-foreground">
                <span>
                  {b.code}: <span dir="ltr">{branch.code}</span>
                </span>
                <span>
                  {b.prefix}: <span dir="ltr">{branch.codePrefix}</span>
                </span>
              </p>
            </div>
            <div className="flex flex-wrap gap-2">
              <Button
                variant="outline"
                size="sm"
                aria-label={`${b.edit}: ${localName(branch, locale)}`}
                onClick={() => openForm(branch)}
              >
                {b.edit}
              </Button>
              {branch.active ? (
                <ConfirmDialog
                  title={b.deactivateTitle}
                  body={b.deactivateBody}
                  confirmLabel={b.deactivate}
                  destructive
                  onConfirm={() => setActive(branch.id, false)}
                >
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={pending}
                    aria-label={`${b.deactivate}: ${localName(branch, locale)}`}
                  >
                    {b.deactivate}
                  </Button>
                </ConfirmDialog>
              ) : (
                <Button
                  variant="outline"
                  size="sm"
                  disabled={pending}
                  aria-label={`${b.activate}: ${localName(branch, locale)}`}
                  onClick={() => setActive(branch.id, true)}
                >
                  {b.activate}
                </Button>
              )}
              <Button
                variant="destructive"
                size="sm"
                aria-label={`${b.delete}: ${localName(branch, locale)}`}
                onClick={() => setDeleting(branch)}
              >
                {b.delete}
              </Button>
            </div>
            <details className="basis-full border-t border-foreground/10 pt-3">
              <summary className="cursor-pointer text-sm font-bold">
                {b.whatsapp.title}
                <span className="sr-only">
                  : <bdi>{localName(branch, locale)}</bdi>
                </span>
              </summary>
              <div className="pt-3">
                <WhatsAppConnectionForm centerId={branch.id} connection={whatsapp[branch.id] ?? null} />
              </div>
            </details>
          </li>
        ))}
      </ul>

      <DeletedBranches deleted={deleted} />

      <Dialog open={form !== null} onOpenChange={(open) => !open && closeForm()}>
        <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>{mode === "new" ? b.addTitle : b.editTitle}</DialogTitle>
            <DialogDescription>{mode === "new" ? b.addDescription : b.editDescription}</DialogDescription>
          </DialogHeader>
          {form !== null && (
            <BranchForm
              key={form === "new" ? "new" : form.id}
              branch={form === "new" ? null : form}
              onDone={closeForm}
            />
          )}
        </DialogContent>
      </Dialog>
      <DeleteBranchDialog branch={deleting} onClose={closeDelete} />
    </>
  );
}
