"use client";

import { useActionState, useId, useState, useTransition } from "react";
import { toast } from "sonner";
import {
  deleteWhatsAppConnectionAction,
  saveWhatsAppConnectionAction,
  testWhatsAppConnectionAction,
} from "@/app/[lang]/(admin)/admin/branches/actions";
import { ConfirmDialog } from "@/components/forms/ConfirmDialog";
import { FieldError, fieldErrorId } from "@/components/forms/FieldError";
import { SubmitButton } from "@/components/forms/SubmitButton";
import { useResultToast } from "@/components/forms/useResultToast";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { formatError } from "@/i18n/format-error";
import { useI18n } from "@/i18n/I18nProvider";
import type { ActionResult } from "@/lib/action-result";
import type { WhatsAppConnectionView } from "@/server/whatsapp/connections";

const PER_MINUTE_DEFAULT = 10;

type Field = "instanceId" | "token" | "perMinute";

/**
 * A branch's «واتساب» settings: instance ID, token (write-only: never filled in, blank keeps
 * the saved one), messages a minute; save, test the saved connection, disconnect.
 */
export function WhatsAppConnectionForm({
  centerId,
  connection,
}: {
  centerId: string;
  connection: WhatsAppConnectionView | null;
}) {
  const { t, locale } = useI18n();
  const w = t.branches.whatsapp;
  const uid = useId();
  // Controlled, so a failed save keeps what was typed. The token always starts empty, and
  // empties again once saved.
  const [instanceId, setInstanceId] = useState(connection?.instanceId ?? "");
  const [token, setToken] = useState("");
  const [perMinute, setPerMinute] = useState(String(connection?.perMinute ?? PER_MINUTE_DEFAULT));
  const [state, formAction] = useActionState<ActionResult<unknown> | null, FormData>(async (prev, form) => {
    const res = await saveWhatsAppConnectionAction(centerId, prev, form);
    if (res.ok) setToken("");
    return res;
  }, null);
  useResultToast(state);

  const [disconnectResult, setDisconnectResult] = useState<ActionResult | null>(null);
  useResultToast(disconnectResult, w.disconnected);
  const [pending, start] = useTransition();

  const test = () =>
    start(async () => {
      const res = await testWhatsAppConnectionAction(centerId);
      if (!res.ok) toast.error(formatError(t.errors, locale, res.error));
      else if (res.data) toast.success(w.testOk);
      else toast.error(w.testFailed);
    });
  const disconnect = () =>
    start(async () => {
      const res = await deleteWhatsAppConnectionAction(centerId);
      setDisconnectResult(res);
      if (res.ok) {
        setInstanceId("");
        setToken("");
        setPerMinute(String(PER_MINUTE_DEFAULT));
      }
    });

  const invalid = (name: Field) => !!state && !state.ok && !!state.fieldErrors?.[name];
  const describe = (name: Field, hint: boolean) =>
    [invalid(name) ? fieldErrorId(name) : null, hint ? `${uid}-${name}-hint` : null].filter(Boolean).join(" ") ||
    undefined;

  return (
    <div className="grid gap-4">
      <div className="flex flex-wrap items-center gap-2">
        <Badge variant={connection ? "default" : "secondary"}>{connection ? w.connected : w.notConnected}</Badge>
        <p className="text-sm text-muted-foreground">{w.intro}</p>
      </div>
      <form action={formAction} className="grid gap-4">
        <div className="flex flex-col gap-1.5">
          <Label htmlFor={`${uid}-instanceId`}>{w.instanceId}</Label>
          <Input
            id={`${uid}-instanceId`}
            name="instanceId"
            dir="ltr"
            className="text-start"
            value={instanceId}
            onChange={(e) => setInstanceId(e.target.value)}
            required
            maxLength={36}
            aria-invalid={invalid("instanceId") || undefined}
            aria-describedby={describe("instanceId", true)}
            autoComplete="off"
            spellCheck={false}
          />
          <p id={`${uid}-instanceId-hint`} className="text-xs text-muted-foreground">
            {w.instanceIdHint}
          </p>
          <FieldError result={state} name="instanceId" />
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor={`${uid}-token`}>{w.token}</Label>
          <Input
            id={`${uid}-token`}
            name="token"
            type="password"
            dir="ltr"
            className="text-start"
            value={token}
            onChange={(e) => setToken(e.target.value)}
            required={!connection}
            maxLength={500}
            placeholder={connection ? w.tokenKeep : undefined}
            aria-invalid={invalid("token") || undefined}
            aria-describedby={describe("token", true)}
            // Not a sign-in password: keep the browser from filling in or saving one.
            autoComplete="new-password"
            spellCheck={false}
          />
          <p id={`${uid}-token-hint`} className="text-xs text-muted-foreground">
            {w.tokenHint}
          </p>
          <FieldError result={state} name="token" />
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor={`${uid}-perMinute`}>{w.perMinute}</Label>
          <Input
            id={`${uid}-perMinute`}
            name="perMinute"
            type="number"
            inputMode="numeric"
            dir="ltr"
            className="max-w-32 text-start"
            min={1}
            max={100}
            step={1}
            value={perMinute}
            onChange={(e) => setPerMinute(e.target.value)}
            required
            aria-invalid={invalid("perMinute") || undefined}
            aria-describedby={describe("perMinute", true)}
          />
          <p id={`${uid}-perMinute-hint`} className="text-xs text-muted-foreground">
            {w.perMinuteHint}
          </p>
          <FieldError result={state} name="perMinute" />
        </div>
        <div className="flex flex-wrap gap-2">
          <SubmitButton>{w.save}</SubmitButton>
          {connection && (
            <>
              <Button type="button" variant="outline" disabled={pending} onClick={test}>
                {w.test}
              </Button>
              <ConfirmDialog
                title={w.disconnectTitle}
                body={w.disconnectBody}
                confirmLabel={w.disconnect}
                destructive
                onConfirm={disconnect}
              >
                <Button type="button" variant="destructive" disabled={pending}>
                  {w.disconnect}
                </Button>
              </ConfirmDialog>
            </>
          )}
        </div>
      </form>
    </div>
  );
}
