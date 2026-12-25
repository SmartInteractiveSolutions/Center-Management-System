"use client";

import { useEffect, useId, useState, useTransition } from "react";
import { toast } from "sonner";
import { createSenderAction, removeSenderAction } from "@/app/[lang]/(admin)/admin/phones/actions";
import { ConfirmDialog } from "@/components/forms/ConfirmDialog";
import { FieldError, fieldErrorId } from "@/components/forms/FieldError";
import { hasFieldError } from "@/components/forms/FormField";
import { useInDesktopApp } from "@/components/shell/useInDesktopApp";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { formatDate, formatNumber } from "@/i18n/format";
import { formatError } from "@/i18n/format-error";
import { useI18n } from "@/i18n/I18nProvider";
import { interpolate } from "@/i18n/interpolate";
import type { ActionResult } from "@/lib/action-result";
import { SENDER_NAME_MAX } from "@/lib/whatsapp/phones";
import type { SenderView } from "@/server/whatsapp/senders";

export type Computer = SenderView & { on: boolean };

/** The computers that send, and the button that makes the one the page is open on send too. */
export function SendingComputers({
  senders,
  checking,
  appUrl,
}: {
  senders: Computer[];
  /** They have just been asked to check in. */
  checking: boolean;
  /** The desktop app's installer, when there is one. */
  appUrl: string | null;
}) {
  const { t, locale } = useI18n();
  const p = t.phones;
  const inApp = useInDesktopApp();
  const [mine, setMine] = useState<string | null | undefined>(undefined);
  const [pending, start] = useTransition();
  const bridge = inApp ? window.saqrDesktop?.sender : undefined;

  useEffect(() => {
    if (!bridge) return;
    let left = false;
    bridge.status().then(
      (s) => !left && setMine(s.senderId),
      () => !left && setMine(null),
    );
    return () => {
      left = true;
    };
  }, [bridge]);

  const isMine = senders.some((s) => s.id === mine);
  const remove = (id: string) =>
    start(async () => {
      const res = await removeSenderAction(id);
      if (!res.ok) toast.error(formatError(t.errors, locale, res.error));
      else {
        toast.success(p.computerRemoved);
        void bridge?.wake();
      }
    });

  return (
    <section aria-labelledby="computers-heading" className="flex flex-col gap-3 rounded-xl bg-card p-4 ring-1 ring-foreground/10">
      <div>
        <h2 id="computers-heading" className="text-lg font-bold">
          {p.computers}
        </h2>
        <p className="text-sm text-muted-foreground">{p.computersIntro}</p>
      </div>

      {senders.length > 0 && (
        <ul className="flex flex-col divide-y divide-border">
          {senders.map((s) => (
            <li key={s.id} className="flex flex-wrap items-center justify-between gap-3 py-2">
              <div className="flex min-w-0 flex-col gap-0.5">
                <span className="flex flex-wrap items-center gap-2">
                  <bdi className="font-medium">{s.name}</bdi>
                  <Badge variant={s.on ? "default" : "secondary"}>{s.on ? p.on : checking ? p.checking : p.off}</Badge>
                  {s.id === mine && <Badge variant="outline">{p.thisComputer}</Badge>}
                </span>
                <span className="text-sm text-muted-foreground">
                  {interpolate(p.phoneCount, { count: formatNumber(s.phones, locale) })}
                  {!s.on && !checking && (
                    <span className="block">
                      {s.lastSeenAt ? interpolate(p.lastSeen, { date: formatDate(s.lastSeenAt, locale) }) : p.neverSeen}
                    </span>
                  )}
                </span>
              </div>
              <ConfirmDialog
                title={p.removeComputerTitle}
                body={p.removeComputerBody}
                confirmLabel={p.removeComputer}
                destructive
                onConfirm={() => remove(s.id)}
              >
                <Button type="button" variant="outline" size="sm" disabled={pending}>
                  {p.removeComputer}
                </Button>
              </ConfirmDialog>
            </li>
          ))}
        </ul>
      )}

      {inApp && !bridge && <GetApp text={p.oldApp} appUrl={appUrl} />}
      {!inApp && senders.length === 0 && <GetApp text={p.noComputer} appUrl={appUrl} />}
      {bridge && mine !== undefined && !isMine && (
        <MakeSender
          onKey={async (key) => {
            const kept = await bridge.register(key).catch(() => ({ ok: false }));
            if (kept.ok) setMine(key.id);
            return kept.ok;
          }}
        />
      )}
    </section>
  );
}

function GetApp({ text, appUrl }: { text: string; appUrl: string | null }) {
  const { t } = useI18n();
  return (
    <div className="flex flex-col gap-2 rounded-lg bg-muted/50 p-3 text-sm">
      <p>{text}</p>
      {appUrl && (
        <a href={appUrl} className="w-fit font-medium underline underline-offset-4">
          {t.phones.getApp}
        </a>
      )}
    </div>
  );
}

/** Names this computer and hands its key to the desktop app; true when the app kept it. */
function MakeSender({ onKey }: { onKey: (key: { id: string; token: string }) => Promise<boolean> }) {
  const { t, locale } = useI18n();
  const p = t.phones;
  const uid = useId();
  const [name, setName] = useState("");
  const [result, setResult] = useState<ActionResult<unknown> | null>(null);
  const [pending, start] = useTransition();
  const make = () =>
    start(async () => {
      const res = await createSenderAction(name);
      setResult(res);
      if (!res.ok) {
        toast.error(formatError(t.errors, locale, res.error));
        return;
      }
      if (await onKey(res.data)) {
        toast.success(p.senderReady);
        return;
      }
      // Nobody holds its key now, so it could never send.
      await removeSenderAction(res.data.id);
      toast.error(p.senderFailed);
    });
  return (
    <form
      className="flex flex-col gap-3 rounded-lg bg-muted/50 p-3"
      onSubmit={(e) => {
        e.preventDefault();
        make();
      }}
    >
      <p className="text-sm">{p.makeSenderBody}</p>
      <div className="flex flex-col gap-1.5">
        <Label htmlFor={`${uid}-name`}>{p.computerName}</Label>
        <Input
          id={`${uid}-name`}
          value={name}
          onChange={(e) => setName(e.target.value)}
          maxLength={SENDER_NAME_MAX}
          autoComplete="off"
          aria-invalid={hasFieldError(result, "name") || undefined}
          aria-describedby={hasFieldError(result, "name") ? fieldErrorId("name") : `${uid}-hint`}
        />
        <p id={`${uid}-hint`} className="text-xs text-muted-foreground">
          {p.computerNameHint}
        </p>
        <FieldError result={result} name="name" />
      </div>
      <Button type="submit" className="w-fit" disabled={pending || !name.trim()}>
        {p.makeSender}
      </Button>
    </form>
  );
}
