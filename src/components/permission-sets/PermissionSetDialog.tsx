"use client";

import { useActionState, useEffect, useId, useState } from "react";
import {
  createPermissionSetAction,
  updatePermissionSetAction,
} from "@/app/[lang]/(admin)/admin/permission-sets/actions";
import { FieldError } from "@/components/forms/FieldError";
import { FormField } from "@/components/forms/FormField";
import { SubmitButton } from "@/components/forms/SubmitButton";
import { useResultToast } from "@/components/forms/useResultToast";
import { Button } from "@/components/ui/button";
import { DialogClose, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { useI18n } from "@/i18n/I18nProvider";
import { localName } from "@/i18n/local-name";
import type { ActionResult } from "@/lib/action-result";
import type { Permission } from "@/lib/permissions";
import type { PermissionSetRow } from "@/server/permission-sets";
import { AccessTable } from "./AccessTable";

type Branch = { name: string; nameEn: string | null };
type Scope = "all" | "branch";

/**
 * The body of the set popup, rendered inside `DialogContent`: create, edit or view a set.
 * `branch` is the switcher's branch (null with "All branches" picked); `canChooseAll` is
 * the owner or the developer. `onDone` runs after a successful save.
 */
export function PermissionSetDialog({
  set,
  mode,
  branch,
  canChooseAll,
  onDone,
}: {
  set: PermissionSetRow | null;
  mode: "create" | "edit" | "view";
  branch: Branch | null;
  canChooseAll: boolean;
  onDone: () => void;
}) {
  const { t } = useI18n();
  const s = t.permissionSets;
  const title = mode === "create" ? s.addTitle : mode === "edit" ? s.editTitle : s.viewTitle;
  return (
    <>
      <DialogHeader>
        <DialogTitle>{title}</DialogTitle>
        <DialogDescription>{mode === "view" ? s.readOnlyNote : s.description}</DialogDescription>
      </DialogHeader>
      {mode === "view" && set ? (
        <SetView set={set} />
      ) : (
        <SetForm set={mode === "edit" ? set : null} branch={branch} canChooseAll={canChooseAll} onDone={onDone} />
      )}
    </>
  );
}

/** A set's scope as text: its branch, or all branches. */
function useScopeName(set: Pick<PermissionSetRow, "centerId" | "centerName" | "centerNameEn">): string {
  const { t, locale } = useI18n();
  if (set.centerId === null || set.centerName === null) return t.permissionSets.allBranches;
  return localName({ name: set.centerName, nameEn: set.centerNameEn }, locale);
}

function SetView({ set }: { set: PermissionSetRow }) {
  const { t } = useI18n();
  const s = t.permissionSets;
  const scopeName = useScopeName(set);
  return (
    <div className="grid gap-4">
      <dl className="grid gap-3 text-sm sm:grid-cols-3">
        <div>
          <dt className="text-muted-foreground">{s.name}</dt>
          <dd className="font-bold">
            <bdi>{set.name}</bdi>
          </dd>
        </div>
        {set.nameEn && (
          <div>
            <dt className="text-muted-foreground">{s.nameEn}</dt>
            <dd className="font-bold">
              <bdi>{set.nameEn}</bdi>
            </dd>
          </div>
        )}
        <div>
          <dt className="text-muted-foreground">{s.scope}</dt>
          <dd className="font-bold">
            <bdi>{scopeName}</bdi>
          </dd>
        </div>
      </dl>
      <section className="grid gap-2">
        <h3 className="text-sm font-medium">{s.access}</h3>
        <AccessTable value={set.permissions} readOnly />
      </section>
      <DialogFooter>
        <DialogClose asChild>
          <Button type="button" variant="outline">
            {t.forms.close}
          </Button>
        </DialogClose>
      </DialogFooter>
    </div>
  );
}

function SetForm({
  set,
  branch,
  canChooseAll,
  onDone,
}: {
  set: PermissionSetRow | null;
  branch: Branch | null;
  canChooseAll: boolean;
  onDone: () => void;
}) {
  const { t, locale } = useI18n();
  const s = t.permissionSets;
  const uid = useId();
  const action = set ? updatePermissionSetAction.bind(null, set.id) : createPermissionSetAction;
  const [state, formAction] = useActionState<ActionResult<unknown> | null, FormData>(action, null);
  useResultToast(state);
  useEffect(() => {
    if (state?.ok) onDone();
  }, [state, onDone]);

  // A one-branch set stays in its own branch whatever the switcher shows; a new or
  // all-branches set can only go to the switcher's branch.
  const ownBranch: Branch | null =
    set && set.centerId !== null && set.centerName !== null
      ? { name: set.centerName, nameEn: set.centerNameEn }
      : branch;

  // Controlled, so a failed save keeps what was typed (React resets uncontrolled forms after an action).
  const [name, setName] = useState(set?.name ?? "");
  const [nameEn, setNameEn] = useState(set?.nameEn ?? "");
  const [scope, setScope] = useState<Scope>(() => {
    if (!canChooseAll) return "branch";
    if (set) return set.centerId === null ? "all" : "branch";
    return ownBranch ? "branch" : "all";
  });
  const [permissions, setPermissions] = useState<Permission[]>(set?.permissions ?? []);

  const branchName = ownBranch ? localName(ownBranch, locale) : null;
  const hintId = `${uid}-scope-hint`;
  const [fixedBefore, fixedAfter = ""] = s.fixedBranch.split("{branch}");

  return (
    <form action={formAction} className="grid gap-4">
      <div className="grid gap-4 sm:grid-cols-2">
        <FormField id={`${uid}-name`} name="name" label={s.name} result={state}>
          {(aria) => (
            <Input
              id={`${uid}-name`}
              name="name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              required
              maxLength={80}
              dir="auto"
              autoComplete="off"
              {...aria}
            />
          )}
        </FormField>
        <FormField id={`${uid}-nameEn`} name="nameEn" label={`${s.nameEn} (${s.optional})`} result={state}>
          {(aria) => (
            <Input
              id={`${uid}-nameEn`}
              name="nameEn"
              value={nameEn}
              onChange={(e) => setNameEn(e.target.value)}
              maxLength={80}
              dir="auto"
              autoComplete="off"
              {...aria}
            />
          )}
        </FormField>
      </div>

      {canChooseAll ? (
        <fieldset className="grid gap-2" aria-describedby={ownBranch ? undefined : hintId}>
          <legend className="mb-1 text-sm font-medium">{s.scope}</legend>
          <div className="flex flex-wrap gap-x-6 gap-y-2">
            <label className="flex min-h-8 cursor-pointer items-center gap-2 text-sm">
              <input
                type="radio"
                name="scope"
                value="all"
                checked={scope === "all"}
                onChange={() => setScope("all")}
                className="size-4 accent-primary"
              />
              {s.allBranches}
            </label>
            <label
              className={`flex min-h-8 items-center gap-2 text-sm ${ownBranch ? "cursor-pointer" : "text-muted-foreground"}`}
            >
              <input
                type="radio"
                name="scope"
                value="branch"
                checked={scope === "branch"}
                onChange={() => setScope("branch")}
                disabled={!ownBranch}
                className="size-4 accent-primary"
              />
              {branchName ? <bdi>{branchName}</bdi> : s.oneBranch}
            </label>
          </div>
          {!ownBranch && (
            <p id={hintId} className="text-xs text-muted-foreground">
              {s.chooseBranchHint}
            </p>
          )}
          <FieldError result={state} name="scope" />
        </fieldset>
      ) : (
        <p className="text-sm">
          <input type="hidden" name="scope" value="branch" />
          {fixedBefore}
          <bdi className="font-bold">{branchName}</bdi>
          {fixedAfter}
        </p>
      )}

      <fieldset className="grid gap-2">
        <legend className="mb-1 text-sm font-medium">{s.access}</legend>
        <AccessTable value={permissions} onChange={setPermissions} />
        <FieldError result={state} name="permissions" />
      </fieldset>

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
