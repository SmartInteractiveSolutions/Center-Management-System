"use client";

import Link from "next/link";
import { useActionState, useId, useState } from "react";
import { createAccountAction } from "@/app/[lang]/(admin)/admin/staff/actions";
import { FormField, selectClass } from "@/components/forms/FormField";
import { SubmitButton } from "@/components/forms/SubmitButton";
import { useResultToast } from "@/components/forms/useResultToast";
import { PermissionsChecklist } from "@/components/staff/PermissionsChecklist";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { localizePath } from "@/i18n/config";
import { useI18n } from "@/i18n/I18nProvider";
import type { ActionResult } from "@/lib/action-result";
import type { Permission } from "@/lib/permissions";
import type { Role } from "@/lib/roles";

/**
 * Creates an account. Success redirects on the server to the new account's page. The
 * password input is uncontrolled and never leaves the form except in the submission.
 */
export function AccountForm({
  roles,
  grantable,
  permissionLabels,
}: {
  roles: Role[];
  grantable: Permission[];
  permissionLabels: Record<Permission, string>;
}) {
  const { t, locale } = useI18n();
  const s = t.staff;
  const uid = useId();
  const [state, formAction] = useActionState<ActionResult<unknown> | null, FormData>(
    createAccountAction.bind(null, locale),
    null,
  );
  useResultToast(state);

  // Controlled, so a failed save keeps what was typed (the password is the exception).
  const [values, setValues] = useState({ name: "", username: "", phone: "", role: roles[0] ?? "" });
  const [perms, setPerms] = useState<Permission[]>([]);
  const set = (k: keyof typeof values) => (v: string) => setValues((p) => ({ ...p, [k]: v }));

  return (
    <form action={formAction} className="grid gap-5">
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
        <FormField id={`${uid}-username`} name="username" label={s.username} hint={s.usernameHint} result={state}>
          {(aria) => (
            <Input
              id={`${uid}-username`}
              name="username"
              required
              dir="ltr"
              className="text-start"
              maxLength={30}
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              autoComplete="off"
              value={values.username}
              onChange={(e) => set("username")(e.target.value)}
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
      </div>

      {values.role === "staff" && grantable.length > 0 && (
        <PermissionsChecklist
          options={grantable}
          labels={permissionLabels}
          value={perms}
          onChange={setPerms}
          result={state}
        />
      )}

      <div className="flex flex-wrap justify-end gap-2">
        <Button asChild variant="outline">
          <Link href={localizePath(locale, "/admin/staff")}>{t.forms.cancel}</Link>
        </Button>
        <SubmitButton>{s.create}</SubmitButton>
      </div>
    </form>
  );
}
