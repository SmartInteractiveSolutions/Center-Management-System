"use client";

import { useActionState, useId, useState, useTransition } from "react";
import {
  resetAccountPasswordAction,
  setAccountActiveAction,
  setAccountPermissionsAction,
  updateAccountAction,
} from "@/app/[lang]/(admin)/admin/staff/actions";
import { ConfirmDialog } from "@/components/forms/ConfirmDialog";
import { FormField, selectClass } from "@/components/forms/FormField";
import { SubmitButton } from "@/components/forms/SubmitButton";
import { useResultToast } from "@/components/forms/useResultToast";
import { PermissionsChecklist } from "@/components/staff/PermissionsChecklist";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useI18n } from "@/i18n/I18nProvider";
import type { ActionResult } from "@/lib/action-result";
import type { Permission } from "@/lib/permissions";
import type { Role } from "@/lib/roles";

export type EditableAccount = {
  id: string;
  name: string;
  username: string;
  phone: string | null;
  role: Role;
  active: boolean;
  permissions: Permission[];
};

type State = ActionResult<unknown> | null;

function Section({ title, description, children }: { title: string; description?: string; children: React.ReactNode }) {
  const id = useId();
  return (
    <section aria-labelledby={id} className="flex flex-col gap-4 rounded-xl bg-card p-4 ring-1 ring-foreground/10">
      <div>
        <h2 id={id} className="text-lg font-bold">
          {title}
        </h2>
        {description && <p className="text-sm text-muted-foreground">{description}</p>}
      </div>
      {children}
    </section>
  );
}

/**
 * The four sections of a manageable account. `roleOptions` and `grantable` are chosen by the
 * server from what the actor may do; the services re-check everything.
 */
export function AccountEditor({
  account,
  roleOptions,
  grantable,
  permissionLabels,
}: {
  account: EditableAccount;
  roleOptions: Role[];
  grantable: Permission[];
  permissionLabels: Record<Permission, string>;
}) {
  return (
    <div className="flex flex-col gap-4">
      <DetailsSection account={account} roleOptions={roleOptions} />
      {account.role === "staff" && grantable.length > 0 && (
        <PermissionsSection account={account} grantable={grantable} labels={permissionLabels} />
      )}
      <ResetSection id={account.id} />
      <StatusSection account={account} />
    </div>
  );
}

function DetailsSection({ account, roleOptions }: { account: EditableAccount; roleOptions: Role[] }) {
  const { t } = useI18n();
  const s = t.staff;
  const uid = useId();
  const [state, action] = useActionState<State, FormData>(updateAccountAction.bind(null, account.id), null);
  useResultToast(state);
  const [values, setValues] = useState({ name: account.name, phone: account.phone ?? "", role: account.role });
  return (
    <Section title={s.detailsTitle}>
      <form action={action} className="grid gap-4">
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
                onChange={(e) => setValues((p) => ({ ...p, name: e.target.value }))}
                {...aria}
              />
            )}
          </FormField>
          <div className="flex flex-col gap-1.5">
            <span className="text-sm font-medium">{s.username}</span>
            <span dir="ltr" className="flex h-8 items-center text-start text-sm">
              {account.username}
            </span>
          </div>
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
                onChange={(e) => setValues((p) => ({ ...p, phone: e.target.value }))}
                {...aria}
              />
            )}
          </FormField>
          {roleOptions.length > 1 ? (
            <FormField id={`${uid}-role`} name="role" label={s.role} result={state}>
              {(aria) => (
                <select
                  id={`${uid}-role`}
                  name="role"
                  value={values.role}
                  onChange={(e) => setValues((p) => ({ ...p, role: e.target.value as Role }))}
                  className={selectClass}
                  {...aria}
                >
                  {roleOptions.map((r) => (
                    <option key={r} value={r}>
                      {t.roles[r]}
                    </option>
                  ))}
                </select>
              )}
            </FormField>
          ) : (
            <div className="flex flex-col gap-1.5">
              <span className="text-sm font-medium">{s.role}</span>
              <span className="flex h-8 items-center text-sm">{t.roles[account.role]}</span>
            </div>
          )}
        </div>
        <div className="flex justify-end">
          <SubmitButton>{s.save}</SubmitButton>
        </div>
      </form>
    </Section>
  );
}

function PermissionsSection({
  account,
  grantable,
  labels,
}: {
  account: EditableAccount;
  grantable: Permission[];
  labels: Record<Permission, string>;
}) {
  const { t } = useI18n();
  const [state, action] = useActionState<State, FormData>(
    setAccountPermissionsAction.bind(null, account.id),
    null,
  );
  useResultToast(state);
  const [perms, setPerms] = useState<Permission[]>(account.permissions.filter((p) => grantable.includes(p)));
  const locked = account.permissions.filter((p) => !grantable.includes(p));
  return (
    <Section title={t.staff.permissionsTitle}>
      <form action={action} className="grid gap-4">
        <PermissionsChecklist options={grantable} labels={labels} locked={locked} value={perms} onChange={setPerms} result={state} />
        <div className="flex justify-end">
          <SubmitButton>{t.staff.save}</SubmitButton>
        </div>
      </form>
    </Section>
  );
}

function ResetSection({ id }: { id: string }) {
  const { t } = useI18n();
  const s = t.staff;
  const uid = useId();
  // The form resets itself after the action, which clears the password; state holds only codes.
  const [state, action] = useActionState<State, FormData>(resetAccountPasswordAction.bind(null, id), null);
  useResultToast(state);
  return (
    <Section title={s.resetTitle} description={s.resetDescription}>
      <form action={action} className="grid gap-4 sm:max-w-sm">
        <FormField id={`${uid}-password`} name="password" label={s.newPassword} hint={s.passwordHint} result={state}>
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
        <div>
          <SubmitButton>{s.resetSubmit}</SubmitButton>
        </div>
      </form>
    </Section>
  );
}

function StatusSection({ account }: { account: EditableAccount }) {
  const { t } = useI18n();
  const s = t.staff;
  const [result, setResult] = useState<ActionResult | null>(null);
  const [pending, start] = useTransition();
  useResultToast(result);
  const run = (active: boolean) => start(async () => setResult(await setAccountActiveAction(account.id, active)));
  return (
    <Section title={s.statusTitle}>
      <div className="flex flex-wrap items-center gap-3">
        <Badge variant={account.active ? "default" : "secondary"}>{account.active ? s.active : s.inactive}</Badge>
        <p className="text-sm text-muted-foreground">{account.active ? s.activeNote : s.inactiveNote}</p>
      </div>
      <div>
        {account.active ? (
          <ConfirmDialog
            title={s.deactivateTitle}
            body={s.deactivateBody}
            confirmLabel={s.deactivate}
            destructive
            onConfirm={() => run(false)}
          >
            <Button variant="outline" disabled={pending}>
              {s.deactivate}
            </Button>
          </ConfirmDialog>
        ) : (
          <Button variant="outline" disabled={pending} onClick={() => run(true)}>
            {s.activate}
          </Button>
        )}
      </div>
    </Section>
  );
}
