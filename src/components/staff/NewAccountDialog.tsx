"use client";

import { PlusIcon } from "lucide-react";
import { useActionState, useCallback, useEffect, useId, useState } from "react";
import { createAccountAction } from "@/app/[lang]/(admin)/admin/staff/actions";
import { FormField, selectClass } from "@/components/forms/FormField";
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
import { useI18n } from "@/i18n/I18nProvider";
import type { ActionResult } from "@/lib/action-result";
import type { Role } from "@/lib/roles";
import type { AssignableSet } from "@/server/permission-sets";
import { PermissionSetSelect } from "./PermissionSetSelect";

/**
 * "New account" on the staff list: a button that opens the form in a popup. `roles` and
 * `sets` are what the server lets this actor create and give here; the service re-checks
 * both. No roles means the actor must pick a branch first. `branchName` is the switcher's
 * branch, where a manager or staff account goes (null in "all branches"); an owner goes to
 * no branch. `defaultOpen` and `defaultRole` are for tests.
 */
export function NewAccountDialog({
  roles,
  sets,
  branchName = null,
  defaultOpen = false,
  defaultRole,
}: {
  roles: Role[];
  sets: AssignableSet[];
  branchName?: string | null;
  defaultOpen?: boolean;
  defaultRole?: Role;
}) {
  const { t } = useI18n();
  const s = t.staff;
  const [open, setOpen] = useState(defaultOpen);
  // Remounts the form on each opening, so a closed popup never keeps what was typed.
  const [n, setN] = useState(0);
  const show = () => {
    setN((prev) => prev + 1);
    setOpen(true);
  };
  const close = useCallback(() => setOpen(false), []);

  return (
    <>
      <Button onClick={show}>
        <PlusIcon aria-hidden />
        {s.add}
      </Button>
      <Dialog open={open} onOpenChange={(next) => !next && close()}>
        <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle>{s.addTitle}</DialogTitle>
            {roles.length > 0 && <DialogDescription>{s.addDescription}</DialogDescription>}
          </DialogHeader>
          {roles.length === 0 ? (
            <>
              <DialogDescription className="rounded-xl bg-muted p-4">{s.chooseBranch}</DialogDescription>
              <DialogFooter>
                <DialogClose asChild>
                  <Button type="button" variant="outline">
                    {t.forms.close}
                  </Button>
                </DialogClose>
              </DialogFooter>
            </>
          ) : (
            <NewAccountFields
              key={n}
              roles={roles}
              sets={sets}
              branchName={branchName}
              defaultRole={defaultRole}
              onDone={close}
            />
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}

/**
 * The password input is uncontrolled and never leaves the form except in the submission.
 * «Owner» is never preselected unless it is the only role, so an owner is made on purpose;
 * picking it hides the branch and the set, which an owner never has.
 */
function NewAccountFields({
  roles,
  sets,
  branchName,
  defaultRole,
  onDone,
}: {
  roles: Role[];
  sets: AssignableSet[];
  branchName: string | null;
  defaultRole?: Role;
  onDone: () => void;
}) {
  const { t } = useI18n();
  const s = t.staff;
  const uid = useId();
  const [state, formAction] = useActionState<ActionResult<unknown> | null, FormData>(createAccountAction, null);
  useResultToast(state, s.created);
  useEffect(() => {
    if (state?.ok) onDone();
  }, [state, onDone]);

  // Controlled, so a failed save keeps what was typed (the password is the exception).
  const [values, setValues] = useState({
    name: "",
    email: "",
    phone: "",
    role: (defaultRole && roles.includes(defaultRole) ? defaultRole : roles.find((r) => r !== "owner")) ?? roles[0] ?? "",
    permissionSetId: "",
  });
  const set = (k: keyof typeof values) => (v: string) => setValues((p) => ({ ...p, [k]: v }));
  const isStaff = values.role === "staff";
  const inBranch = values.role !== "owner" && branchName !== null;
  const blocked = isStaff && sets.length === 0;

  return (
    <form action={formAction} className="grid gap-4">
      <div className="grid gap-4 sm:grid-cols-2">
        <FormField id={`${uid}-name`} name="name" label={s.name} result={state}>
          {(aria) => (
            <Input
              id={`${uid}-name`}
              name="name"
              required
              maxLength={80}
              autoComplete="off"
              value={values.name}
              onChange={(e) => set("name")(e.target.value)}
              {...aria}
            />
          )}
        </FormField>
        <FormField id={`${uid}-email`} name="email" label={s.email} hint={s.emailHint} result={state}>
          {(aria) => (
            <Input
              id={`${uid}-email`}
              name="email"
              type="email"
              required
              dir="ltr"
              className="text-start"
              maxLength={254}
              placeholder={s.emailPlaceholder}
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              autoComplete="off"
              value={values.email}
              onChange={(e) => set("email")(e.target.value)}
              {...aria}
            />
          )}
        </FormField>
        <FormField id={`${uid}-password`} name="password" label={s.password} hint={s.passwordHint} result={state}>
          {(aria) => (
            <Input
              id={`${uid}-password`}
              name="password"
              type="password"
              required
              dir="ltr"
              className="text-start"
              minLength={8}
              maxLength={128}
              autoComplete="new-password"
              {...aria}
            />
          )}
        </FormField>
        <FormField id={`${uid}-phone`} name="phone" label={`${s.phone} (${s.optional})`} result={state}>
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
        <FormField id={`${uid}-role`} name="role" label={s.role} result={state}>
          {(aria) => (
            <select
              id={`${uid}-role`}
              name="role"
              required
              value={values.role}
              onChange={(e) => set("role")(e.target.value)}
              className={selectClass}
              {...aria}
            >
              {roles.map((r) => (
                <option key={r} value={r}>
                  {t.roles[r]}
                </option>
              ))}
            </select>
          )}
        </FormField>
        {inBranch && (
          <div className="flex flex-col gap-1.5">
            <span className="text-sm font-medium">{s.branch}</span>
            <p className="rounded-lg bg-muted px-3 py-2 text-sm">
              <bdi>{branchName}</bdi>
            </p>
          </div>
        )}
        {isStaff &&
          (sets.length > 0 ? (
            <PermissionSetSelect
              id={`${uid}-set`}
              sets={sets}
              value={values.permissionSetId}
              onChange={set("permissionSetId")}
              result={state}
            />
          ) : (
            <div className="flex flex-col gap-1.5">
              <span className="text-sm font-medium">{s.set}</span>
              <p role="status" className="rounded-lg bg-muted p-3 text-sm text-muted-foreground">
                {s.noSetsAvailable}
              </p>
            </div>
          ))}
      </div>
      {!roles.some((r) => r !== "owner") && branchName === null && (
        <p className="text-sm text-muted-foreground">{s.ownerOnlyHere}</p>
      )}

      <DialogFooter>
        <DialogClose asChild>
          <Button type="button" variant="outline">
            {t.forms.cancel}
          </Button>
        </DialogClose>
        <SubmitButton disabled={blocked}>{s.create}</SubmitButton>
      </DialogFooter>
    </form>
  );
}
