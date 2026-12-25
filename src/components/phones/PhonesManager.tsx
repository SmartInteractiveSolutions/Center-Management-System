"use client";

import { PlusIcon } from "lucide-react";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useState, useTransition } from "react";
import { toast } from "sonner";
import {
  relinkPhoneAction,
  removePhoneAction,
  setPhoneEnabledAction,
  wakeSendersAction,
} from "@/app/[lang]/(admin)/admin/phones/actions";
import { ConfirmDialog } from "@/components/forms/ConfirmDialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { formatError } from "@/i18n/format-error";
import { useI18n } from "@/i18n/I18nProvider";
import { localName } from "@/i18n/local-name";
import type { ActionResult } from "@/lib/action-result";
import { shownNumber } from "@/lib/whatsapp/phones";
import type { PhoneView } from "@/server/whatsapp/phones";
import { AddPhoneDialog, LinkDialog, PhoneNumbers, PhoneSettingsDialog, type Branch } from "./PhoneDialogs";
import { SendingComputers, type Computer } from "./SendingComputers";

/** How often the page refreshes while a phone is being linked, just after it opened, and otherwise. */
const LINKING_REFRESH_MS = 3_000;
const CHECKING_REFRESH_MS = 5_000;
const REFRESH_MS = 30_000;
/** A computer that is on answers the wake-up well within this. */
const CHECKING_MS = 45_000;
/** Idle computers rest between check-ins; while the page is open they are asked again. */
const WAKE_MS = 4 * 60_000;

/** The sending computers and each branch's phones, with everything the owner can change about them. */
export function PhonesManager({
  branches,
  phones,
  senders,
  appUrl,
}: {
  branches: Branch[];
  phones: PhoneView[];
  senders: Computer[];
  appUrl: string | null;
}) {
  const { t, locale } = useI18n();
  const p = t.phones;
  const router = useRouter();
  const [adding, setAdding] = useState(false);
  const [linkingId, setLinkingId] = useState<string | null>(null);
  const [settingsId, setSettingsId] = useState<string | null>(null);
  const [checking, setChecking] = useState(true);
  const [pending, start] = useTransition();

  const wake = useCallback(() => {
    void wakeSendersAction().catch(() => {});
    void window.saqrDesktop?.sender?.wake().catch(() => {});
  }, []);
  useEffect(() => {
    wake();
    const done = setTimeout(() => setChecking(false), CHECKING_MS);
    const timer = setInterval(() => document.visibilityState === "visible" && wake(), WAKE_MS);
    return () => {
      clearTimeout(done);
      clearInterval(timer);
    };
  }, [wake]);

  const linking = phones.some((x) => x.state === "linking");
  const everyMs = linking ? LINKING_REFRESH_MS : checking && senders.length > 0 ? CHECKING_REFRESH_MS : REFRESH_MS;
  useEffect(() => {
    const timer = setInterval(() => document.visibilityState === "visible" && router.refresh(), everyMs);
    return () => clearInterval(timer);
  }, [everyMs, router]);

  const run = (action: () => Promise<ActionResult>, done?: string, after?: () => void) =>
    start(async () => {
      const res = await action();
      if (!res.ok) {
        toast.error(formatError(t.errors, locale, res.error));
        return;
      }
      if (done) toast.success(done);
      void window.saqrDesktop?.sender?.wake().catch(() => {});
      after?.();
    });

  const linked = phones.find((x) => x.id === linkingId);
  const settings = phones.find((x) => x.id === settingsId);
  /** One obvious computer: straight to the code. Otherwise the dialog asks which. */
  const link = (phone: PhoneView) => {
    const senderId = phone.senderId ?? (senders.length === 1 ? senders[0].id : null);
    if (phone.state === "linking" || !senderId) setLinkingId(phone.id);
    else run(() => relinkPhoneAction(phone.id, senderId), undefined, () => setLinkingId(phone.id));
  };

  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-black">{p.title}</h1>
        {senders.length > 0 && (
          <Button type="button" onClick={() => setAdding(true)}>
            <PlusIcon aria-hidden />
            {p.add}
          </Button>
        )}
        <p className="basis-full text-sm text-muted-foreground">{p.intro}</p>
        <p className="basis-full rounded-lg bg-muted px-3 py-2 text-sm">{p.risk}</p>
      </div>

      <SendingComputers senders={senders} checking={checking} appUrl={appUrl} />

      {phones.length === 0 && senders.length > 0 && <p className="text-sm text-muted-foreground">{p.empty}</p>}
      {phones.length > 0 &&
        branches.map((branch) => {
          const here = phones.filter((x) => x.centerId === branch.id);
          return (
            <section key={branch.id} aria-labelledby={`phones-${branch.id}`} className="flex flex-col gap-3">
              <h2 id={`phones-${branch.id}`} className="text-lg font-bold">
                {localName(branch, locale)}
              </h2>
              {here.length === 0 && <p className="text-sm text-muted-foreground">{p.noBranchPhones}</p>}
              <ul className="grid gap-3">
                {here.map((phone) => (
                  <PhoneCard
                    key={phone.id}
                    phone={phone}
                    checking={checking}
                    disabled={pending}
                    canLink={senders.length > 0}
                    onLink={() => link(phone)}
                    onSettings={() => setSettingsId(phone.id)}
                    onEnabled={(on) => run(() => setPhoneEnabledAction(phone.id, on), on ? p.turnedOn : p.turnedOff)}
                    onRemove={() => run(() => removePhoneAction(phone.id), p.removed)}
                  />
                ))}
              </ul>
            </section>
          );
        })}

      {adding && (
        <AddPhoneDialog
          branches={branches}
          senders={senders}
          onClose={() => setAdding(false)}
          onAdded={(id) => {
            setAdding(false);
            setLinkingId(id);
            void window.saqrDesktop?.sender?.wake().catch(() => {});
          }}
        />
      )}
      {linked && <LinkDialog key={linked.id} phone={linked} senders={senders} onClose={() => setLinkingId(null)} />}
      {settings && <PhoneSettingsDialog key={settings.id} phone={settings} onClose={() => setSettingsId(null)} />}
    </>
  );
}

function PhoneCard({
  phone,
  checking,
  disabled,
  canLink,
  onLink,
  onSettings,
  onEnabled,
  onRemove,
}: {
  phone: PhoneView;
  checking: boolean;
  disabled: boolean;
  canLink: boolean;
  onLink: () => void;
  onSettings: () => void;
  onEnabled: (on: boolean) => void;
  onRemove: () => void;
}) {
  const { t } = useI18n();
  const p = t.phones;
  const sending = phone.enabled && !phone.stopReason;
  const label = (action: string) => `${action}: ${phone.label}`;
  const linkText = phone.state === "linking" ? p.next : phone.mobile ? p.relink : p.link;
  return (
    <li className="flex flex-wrap items-center justify-between gap-3 rounded-xl bg-card p-4 ring-1 ring-foreground/10">
      <div className="flex min-w-0 flex-col gap-1">
        <div className="flex flex-wrap items-center gap-2">
          <bdi className="font-bold">{phone.label}</bdi>
          <Badge variant={phone.state === "connected" ? "default" : "secondary"}>{p.state[phone.state]}</Badge>
          {phone.state !== "unlinked" && !phone.enabled && <Badge variant="outline">{t.phonePicker.blocks.off}</Badge>}
        </div>
        {phone.mobile && (
          <span dir="ltr" className="w-fit text-sm tabular-nums text-muted-foreground">
            {shownNumber(phone.mobile)}
          </span>
        )}
        <PhoneNumbers phone={phone} />
        {phone.block === "computerOff" && !checking && <p className="text-sm text-muted-foreground">{t.phonePicker.blocks.computerOff}</p>}
        {phone.stopReason && <p className="max-w-prose text-sm text-destructive">{p.stopReasons[phone.stopReason]}</p>}
        {phone.duplicate && <p className="max-w-prose text-sm text-destructive">{p.duplicate}</p>}
      </div>
      <div className="flex flex-wrap gap-2">
        {phone.state !== "connected" && canLink && (
          <Button type="button" size="sm" disabled={disabled} aria-label={label(linkText)} onClick={onLink}>
            {linkText}
          </Button>
        )}
        <Button type="button" variant="outline" size="sm" aria-label={label(p.settings)} onClick={onSettings}>
          {p.settings}
        </Button>
        {(phone.state === "connected" || phone.state === "offline") && (
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={disabled}
            aria-label={label(sending ? p.turnOff : p.turnOn)}
            onClick={() => onEnabled(!sending)}
          >
            {sending ? p.turnOff : p.turnOn}
          </Button>
        )}
        <ConfirmDialog title={p.removeTitle} body={p.removeBody} confirmLabel={p.remove} destructive onConfirm={onRemove}>
          <Button type="button" variant="destructive" size="sm" disabled={disabled} aria-label={label(p.remove)}>
            {p.remove}
          </Button>
        </ConfirmDialog>
      </div>
    </li>
  );
}
