"use client";

import { useActionState, useId, useState, useTransition } from "react";
import {
  resetAccountPasswordAction,
  setAccountActiveAction,
  updateAccountAction,
} from "@/app/[lang]/(admin)/admin/staff/actions";
import { ConfirmDialog } from "@/components/forms/ConfirmDialog";
import { FormField, selectClass } from "@/components/forms/FormField";
import { SubmitButton } from "@/components/forms/SubmitButton";
import { useResultToast } from "@/components/forms/useResultToast";
import { PermissionSetPicker } from "@/components/staff/PermissionSetPicker";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { fill } from "@/i18n/fill";
import { useI18n } from "@/i18n/I18nProvider";
import type { ActionResult } from "@/lib/action-result";
import type { Permission } from "@/lib/permissions";
import type { Role } from "@/lib/roles";
import type { AssignableSet } from "@/server/permission-sets";

export type EditableAccount = {
  id: string;
  name: string;
  /** Shown only when there is no `email` (a username-made account). */
  username: string;
  /** The email the account signs in with, or null for a username-made account. */
  email: string | null;
  phone: string | null;
  role: Role;
  active: boolean;
  /** The staff account's set, or null (no access yet). */
  permissionSet: { id: string; name: string; nameEn: string | null } | null;
  /** The set's effective cells. */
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
 * The four sections of a manageable account. `roleOptions` and `sets` are chosen by the
 * server from what the actor may do; the services re-check everything.
 */
export function AccountEditor({
  account,
  roleOptions,
  sets,
}: {
  account: EditableAccount;
  roleOptions: Role[];
  sets: AssignableSet[];
}) {
  return (
    <div className="flex flex-col gap-4">
      <DetailsSection account={account} roleOptions={roleOptions} />
      {account.role === "staff" && <PermissionSetSection account={account} sets={sets} />}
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
  const [values, setValues] = useState({
    name: account.name,
    email: account.email ?? "",
    phone: account.phone ?? "",
    role: account.role,
  });
  // A username-made account may get an email (or stay as it is); a real one can't be emptied.
  const emailHint = account.email
    ? s.emailHint
    : fill(s.emailUnsetHint, { username: <bdi dir="ltr">{account.username}</bdi> });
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
          <FormField id={`${uid}-email`} name="email" label={s.email} hint={emailHint} result={state}>
            {(aria) => (
              <Input
                id={`${uid}-email`}
                name="email"
                type="email"
                required={account.email !== null}
                dir="ltr"
                className="text-start"
                maxLength={254}
                placeholder={s.emailPlaceholder}
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck={false}
                autoComplete="off"
                value={values.email}
                onChange={(e) => setValues((p) => ({ ...p, email: e.target.value }))}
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

/** The account's set: change it (never clear it, R11) and see what the chosen set allows. */
function PermissionSetSection({ account, sets }: { account: EditableAccount; sets: AssignableSet[] }) {
  const { t } = useI18n();
  return (
    <Section title={t.staff.set}>
      <PermissionSetPicker
        accountId={account.id}
        current={account.permissionSet}
        sets={sets}
        currentPermissions={account.permissions}
      />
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
