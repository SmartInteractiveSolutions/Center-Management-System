"use client";

import { useId, useState, useTransition } from "react";
import { CopyIcon, KeyRoundIcon, SparklesIcon } from "lucide-react";
import { toast } from "sonner";
import {
  createLinkedLoginAction,
  resetLinkedLoginPasswordAction,
  setLinkedLoginActiveAction,
} from "@/app/[lang]/(admin)/admin/students/[id]/actions";
import { ConfirmDialog } from "@/components/forms/ConfirmDialog";
import { FormField } from "@/components/forms/FormField";
import { SubmitButton } from "@/components/forms/SubmitButton";
import { useResultToast } from "@/components/forms/useResultToast";
import { Badge } from "@/components/ui/badge";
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
import { fill } from "@/i18n/fill";
import { useI18n } from "@/i18n/I18nProvider";
import type { ActionResult } from "@/lib/action-result";
import type { LoginKind } from "@/server/students/logins";
import type { LoginSummary } from "@/server/students/parents";

// A student's or parent's login (spec §7): none yet («اعمل حساب» with a password), or its
// username with a new password and deactivate/reactivate, like the staff accounts screen.
// A password the creator typed is shown once, in a dialog with a copy button, and then
// forgotten: the server never sends it back, and it is never stored here after the dialog.

/** No look-alike characters (0/O, 1/l/I), so it can be read out loud or copied by hand. */
const PASSWORD_ALPHABET = "abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const SUGGESTED_LENGTH = 10;

/** A random password from the browser's secure generator. */
function suggestPassword(): string {
  const bytes = crypto.getRandomValues(new Uint32Array(SUGGESTED_LENGTH));
  return Array.from(bytes, (b) => PASSWORD_ALPHABET[b % PASSWORD_ALPHABET.length]).join("");
}

type Shown = { username: string; password: string };

/** The password field with «اقترح باسورد»; controlled, so a refused save keeps it. */
function PasswordField({
  id,
  label,
  value,
  onChange,
  result,
}: {
  id: string;
  label: string;
  value: string;
  onChange: (v: string) => void;
  result: ActionResult<unknown> | null;
}) {
  const { t } = useI18n();
  const s = t.logins;
  return (
    <FormField id={id} name="password" label={label} hint={s.passwordHint} result={result}>
      {(aria) => (
        <div className="flex gap-2">
          <Input
            id={id}
            name="password"
            type="password"
            required
            dir="ltr"
            className="text-start"
            minLength={8}
            maxLength={128}
            autoComplete="new-password"
            value={value}
            onChange={(e) => onChange(e.target.value)}
            {...aria}
          />
          <Button type="button" variant="outline" onClick={() => onChange(suggestPassword())}>
            <SparklesIcon aria-hidden />
            {s.suggest}
          </Button>
        </div>
      )}
    </FormField>
  );
}

/**
 * A form that sends `password` to `send` and, on success, hands the password it sent to
 * `onDone`. It calls the action itself (not `useActionState`), so the result reaches the
 * parent even when the page refreshes and this form is replaced.
 */
function PasswordForm({
  label,
  submitLabel,
  send,
  onDone,
}: {
  label: string;
  submitLabel: string;
  send: (form: FormData) => Promise<ActionResult<unknown>>;
  onDone: (password: string, username?: string) => void;
}) {
  const uid = useId();
  const [password, setPassword] = useState("");
  const [result, setResult] = useState<ActionResult<unknown> | null>(null);
  // Errors only: success opens the password dialog, which says enough.
  useResultToast(result && !result.ok ? result : null);

  const submit = async (form: FormData) => {
    const sent = form.get("password");
    const res = await send(form);
    setResult(res);
    if (res.ok && typeof sent === "string") {
      setPassword("");
      const data = res.data as { username?: unknown } | undefined;
      onDone(sent, typeof data?.username === "string" ? data.username : undefined);
    }
  };

  return (
    <form action={submit} className="grid gap-3 sm:max-w-md">
      <PasswordField id={`${uid}-password`} label={label} value={password} onChange={setPassword} result={result} />
      <div>
        <SubmitButton>
          <KeyRoundIcon aria-hidden />
          {submitLabel}
        </SubmitButton>
      </div>
    </form>
  );
}

/** The password, once: the username and the password in `<bdi>`, and a copy button. */
function ShownOnceDialog({ shown, onClose }: { shown: Shown | null; onClose: () => void }) {
  const { t } = useI18n();
  const s = t.logins;
  const copy = async () => {
    if (!shown) return;
    try {
      await navigator.clipboard.writeText(shown.password);
      toast.success(s.copied);
    } catch {
      toast.error(s.copyFailed);
    }
  };
  return (
    <Dialog open={shown !== null} onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{s.onceTitle}</DialogTitle>
          <DialogDescription>{s.onceBody}</DialogDescription>
        </DialogHeader>
        {shown && (
          <dl className="grid grid-cols-[auto_1fr] items-center gap-x-4 gap-y-2 rounded-lg bg-muted p-3 text-sm">
            <dt className="text-muted-foreground">{s.username}</dt>
            <dd className="font-bold">
              <bdi dir="ltr">{shown.username}</bdi>
            </dd>
            <dt className="text-muted-foreground">{s.password}</dt>
            <dd className="font-mono text-base font-bold">
              <bdi dir="ltr">{shown.password}</bdi>
            </dd>
          </dl>
        )}
        <DialogFooter>
          <Button type="button" variant="outline" onClick={copy}>
            <CopyIcon aria-hidden />
            {s.copy}
          </Button>
          <DialogClose asChild>
            <Button type="button">{s.done}</Button>
          </DialogClose>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Deactivate (asks first) or reactivate. */
function StatusButton({ kind, id, login }: { kind: LoginKind; id: string; login: LoginSummary }) {
  const { t } = useI18n();
  const s = t.logins;
  const [result, setResult] = useState<ActionResult<unknown> | null>(null);
  const [pending, start] = useTransition();
  useResultToast(result);
  const run = (active: boolean) =>
    start(async () => {
      const res = await setLinkedLoginActiveAction(kind, id, active);
      // Already banned for another reason: nothing changed, so no "saved".
      if (res.ok && res.data === "bannedElsewhere") toast.error(s.bannedElsewhere);
      else setResult(res);
    });
  if (login.deactivated) {
    return (
      <Button variant="outline" disabled={pending} onClick={() => run(true)}>
        {s.activate}
      </Button>
    );
  }
  return (
    <ConfirmDialog
      title={s.deactivateTitle}
      body={fill(s.deactivateBody, { username: <bdi dir="ltr">{login.username}</bdi> })}
      confirmLabel={s.deactivate}
      destructive
      onConfirm={() => run(false)}
    >
      <Button variant="outline" disabled={pending}>
        {s.deactivate}
      </Button>
    </ConfirmDialog>
  );
}

/**
 * One login: the student's (`students.edit` manages it) or the parent's (`parents.edit`).
 * `canManage` only shows or hides the controls; the services check again.
 */
export function LinkedLogin({
  kind,
  id,
  login,
  canManage,
}: {
  kind: LoginKind;
  id: string;
  login: LoginSummary | null;
  canManage: boolean;
}) {
  const { t } = useI18n();
  const s = t.logins;
  const headingId = useId();
  // Lives here, above the forms, so a page refresh after the save can't close it.
  const [shown, setShown] = useState<Shown | null>(null);

  const status = !login
    ? null
    : login.deactivated
      ? { label: s.deactivated, variant: "secondary" as const }
      : login.banned
        ? { label: s.blocked, variant: "destructive" as const }
        : { label: s.active, variant: "default" as const };

  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-3 rounded-lg bg-muted/40 p-3">
      <div className="flex flex-wrap items-center gap-2">
        <h3 id={headingId} className="me-auto font-bold">
          {kind === "student" ? s.studentTitle : s.parentTitle}
        </h3>
        {status && <Badge variant={status.variant}>{status.label}</Badge>}
      </div>

      {!login ? (
        <>
          <p className="text-sm text-muted-foreground">{s.none}</p>
          {canManage && (
            <PasswordForm
              label={s.password}
              submitLabel={s.create}
              send={(form) => createLinkedLoginAction(kind, id, null, form)}
              onDone={(password, username) => {
                toast.success(s.created);
                if (username) setShown({ username, password });
              }}
            />
          )}
        </>
      ) : (
        <>
          <p className="text-sm">
            <span className="text-muted-foreground">{s.username}: </span>
            <bdi dir="ltr" className="font-bold">
              {login.username}
            </bdi>
          </p>
          {login.banned && !login.deactivated && (
            <p className="text-sm text-muted-foreground">{kind === "student" ? s.blockedStudent : s.blockedParent}</p>
          )}
          {canManage && (
            <>
              <PasswordForm
                label={s.newPassword}
                submitLabel={s.resetSubmit}
                send={(form) => resetLinkedLoginPasswordAction(kind, id, null, form)}
                onDone={(password) => {
                  toast.success(s.passwordChanged);
                  setShown({ username: login.username, password });
                }}
              />
              <p className="text-xs text-muted-foreground">{s.resetNote}</p>
              <div>
                <StatusButton kind={kind} id={id} login={login} />
              </div>
            </>
          )}
        </>
      )}

      <ShownOnceDialog shown={shown} onClose={() => setShown(null)} />
    </section>
  );
}
