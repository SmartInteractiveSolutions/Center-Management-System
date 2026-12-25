"use client";

import { Loader2Icon } from "lucide-react";
import { useEffect, useId, useState, useTransition } from "react";
import { toast } from "sonner";
import { createPhoneAction, relinkPhoneAction, updatePhoneAction } from "@/app/[lang]/(admin)/admin/phones/actions";
import { FormField, selectClass } from "@/components/forms/FormField";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { formatMinute, formatNumber } from "@/i18n/format";
import { formatError } from "@/i18n/format-error";
import { useI18n } from "@/i18n/I18nProvider";
import { interpolate, isolate } from "@/i18n/interpolate";
import { localName } from "@/i18n/local-name";
import type { ActionResult } from "@/lib/action-result";
import { PHONE_LABEL_MAX, PHONE_LIMITS, shownNumber } from "@/lib/whatsapp/phones";
import type { PhoneView } from "@/server/whatsapp/phones";
import { QrCode } from "./QrCode";
import type { Computer } from "./SendingComputers";

export type Branch = { id: string; name: string; nameEn: string | null };

/** Without a code from the computer for this long, the dialog says what to check. */
const SLOW_CODE_MS = 40_000;

function ComputerField({
  id,
  senders,
  value,
  onChange,
  result,
}: {
  id: string;
  senders: Computer[];
  value: string;
  onChange: (id: string) => void;
  result: ActionResult<unknown> | null;
}) {
  const { t } = useI18n();
  return (
    <FormField id={id} name="senderId" label={t.phones.computer} result={result}>
      {(aria) => (
        <select id={id} className={selectClass} value={value} onChange={(e) => onChange(e.target.value)} {...aria}>
          {senders.map((s) => (
            <option key={s.id} value={s.id}>
              {s.name}
            </option>
          ))}
        </select>
      )}
    </FormField>
  );
}

/** Names a new phone and picks its branch and computer; its code follows in `LinkDialog`. */
export function AddPhoneDialog({
  branches,
  senders,
  onClose,
  onAdded,
}: {
  branches: Branch[];
  senders: Computer[];
  onClose: () => void;
  onAdded: (id: string) => void;
}) {
  const { t, locale } = useI18n();
  const p = t.phones;
  const uid = useId();
  const [label, setLabel] = useState("");
  const [centerId, setCenterId] = useState(branches[0]?.id ?? "");
  const [senderId, setSenderId] = useState((senders.find((s) => s.on) ?? senders[0])?.id ?? "");
  const [result, setResult] = useState<ActionResult<unknown> | null>(null);
  const [pending, start] = useTransition();
  const add = () =>
    start(async () => {
      const res = await createPhoneAction({ centerId, senderId, label });
      setResult(res);
      if (res.ok) onAdded(res.data.id);
      else toast.error(formatError(t.errors, locale, res.error));
    });
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{p.addTitle}</DialogTitle>
          <DialogDescription>{p.addBody}</DialogDescription>
        </DialogHeader>
        <form
          className="flex flex-col gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            add();
          }}
        >
          <FormField id={`${uid}-label`} name="label" label={p.label} hint={p.labelHint} result={result}>
            {(aria) => (
              <Input id={`${uid}-label`} value={label} onChange={(e) => setLabel(e.target.value)} maxLength={PHONE_LABEL_MAX} autoComplete="off" {...aria} />
            )}
          </FormField>
          <FormField id={`${uid}-branch`} name="centerId" label={p.branch} result={result}>
            {(aria) => (
              <select id={`${uid}-branch`} className={selectClass} value={centerId} onChange={(e) => setCenterId(e.target.value)} {...aria}>
                {branches.map((b) => (
                  <option key={b.id} value={b.id}>
                    {localName(b, locale)}
                  </option>
                ))}
              </select>
            )}
          </FormField>
          {senders.length > 1 && (
            <ComputerField id={`${uid}-computer`} senders={senders} value={senderId} onChange={setSenderId} result={result} />
          )}
          <DialogFooter>
            <Button type="submit" disabled={pending || !label.trim()}>
              {pending && <Loader2Icon aria-hidden className="animate-spin" />}
              {p.next}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** The code to scan, kept fresh by the page's refreshes, until the phone is linked or time runs out. */
export function LinkDialog({ phone, senders, onClose }: { phone: PhoneView; senders: Computer[]; onClose: () => void }) {
  const { t, locale } = useI18n();
  const p = t.phones;
  const uid = useId();
  const [senderId, setSenderId] = useState(phone.senderId ?? (senders.find((s) => s.on) ?? senders[0])?.id ?? "");
  const [pending, start] = useTransition();
  const waiting = phone.state === "linking" && !phone.qr;
  const again = () =>
    start(async () => {
      const res = await relinkPhoneAction(phone.id, senderId);
      if (!res.ok) toast.error(formatError(t.errors, locale, res.error));
    });
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>
            {p.linkTitle}: <bdi>{phone.label}</bdi>
          </DialogTitle>
          <DialogDescription>{phone.state === "linking" ? p.linkBody : ""}</DialogDescription>
        </DialogHeader>

        {phone.state === "linking" && (
          <>
            <ol className="flex list-decimal flex-col gap-1 ps-5 text-sm">
              {p.steps.map((step) => (
                <li key={step}>{step}</li>
              ))}
            </ol>
            <div className="flex min-h-72 items-center justify-center">
              {phone.qr ? <QrCode text={phone.qr} label={p.codeLabel} /> : waiting && <WaitingCode key={String(phone.linkUntil)} />}
            </div>
          </>
        )}

        {(phone.state === "connected" || phone.state === "offline") && (
          <p role="status" className="font-medium">
            {interpolate(p.linked, { number: isolate(shownNumber(phone.mobile) ?? "") })}
          </p>
        )}

        {phone.state === "unlinked" && (
          <>
            <p role="alert" className="text-sm">
              {phone.duplicate ? p.duplicate : p.linkOver}
            </p>
            {(senders.length > 1 || !phone.senderId) && senders.length > 0 && (
              <ComputerField id={`${uid}-computer`} senders={senders} value={senderId} onChange={setSenderId} result={null} />
            )}
          </>
        )}

        <DialogFooter>
          {phone.state === "unlinked" ? (
            <Button type="button" disabled={pending || !senderId} onClick={again}>
              {p.again}
            </Button>
          ) : (
            <Button type="button" variant={phone.state === "linking" ? "outline" : "default"} onClick={onClose}>
              {p.close}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function WaitingCode() {
  const { t } = useI18n();
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setSlow(true), SLOW_CODE_MS);
    return () => clearTimeout(timer);
  }, []);
  return (
    <p role="status" className="flex max-w-xs items-center gap-2 text-sm text-muted-foreground">
      <Loader2Icon aria-hidden className="size-5 shrink-0 animate-spin" />
      {slow ? t.phones.waitingLong : t.phones.waitingCode}
    </p>
  );
}

const HOURS = Array.from({ length: 25 }, (_, h) => h * 60);

/** A phone's name, daily limit, speed and hours. */
export function PhoneSettingsDialog({ phone, onClose }: { phone: PhoneView; onClose: () => void }) {
  const { t, locale } = useI18n();
  const p = t.phones;
  const uid = useId();
  const [v, setV] = useState({
    label: phone.label,
    perDay: String(phone.perDay),
    perMinute: String(phone.perMinute),
    fromMinute: phone.fromMinute,
    toMinute: phone.toMinute,
  });
  const [result, setResult] = useState<ActionResult<unknown> | null>(null);
  const [pending, start] = useTransition();
  const save = () =>
    start(async () => {
      const res = await updatePhoneAction(phone.id, v);
      setResult(res);
      if (!res.ok) {
        toast.error(formatError(t.errors, locale, res.error));
        return;
      }
      toast.success(t.toast.saved);
      onClose();
    });
  const hour = (m: number) => (m % 1440 === 0 ? p.midnight : formatMinute(m, locale));
  const number = (name: "perDay" | "perMinute", label: string, hint: string) => (
    <FormField id={`${uid}-${name}`} name={name} label={label} hint={hint} result={result}>
      {(aria) => (
        <Input
          id={`${uid}-${name}`}
          type="number"
          inputMode="numeric"
          dir="ltr"
          className="text-start"
          min={PHONE_LIMITS[name].min}
          max={PHONE_LIMITS[name].max}
          step={1}
          required
          value={v[name]}
          onChange={(e) => setV((x) => ({ ...x, [name]: e.target.value }))}
          {...aria}
        />
      )}
    </FormField>
  );
  const time = (name: "fromMinute" | "toMinute", label: string, hours: number[]) => (
    <FormField id={`${uid}-${name}`} name={name} label={label} result={result}>
      {(aria) => (
        <select
          id={`${uid}-${name}`}
          className={selectClass}
          value={v[name]}
          onChange={(e) => setV((x) => ({ ...x, [name]: Number(e.target.value) }))}
          {...aria}
        >
          {hours.map((m) => (
            <option key={m} value={m}>
              {hour(m)}
            </option>
          ))}
        </select>
      )}
    </FormField>
  );
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>
            {p.settingsTitle}: <bdi>{phone.label}</bdi>
          </DialogTitle>
          <DialogDescription>{p.settingsBody}</DialogDescription>
        </DialogHeader>
        <form
          className="flex flex-col gap-4"
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            save();
          }}
        >
          <FormField id={`${uid}-label`} name="label" label={p.label} result={result}>
            {(aria) => (
              <Input
                id={`${uid}-label`}
                value={v.label}
                onChange={(e) => setV((x) => ({ ...x, label: e.target.value }))}
                maxLength={PHONE_LABEL_MAX}
                autoComplete="off"
                {...aria}
              />
            )}
          </FormField>
          {number("perDay", p.perDay, p.perDayHint)}
          {number("perMinute", p.perMinute, p.perMinuteHint)}
          <div className="grid grid-cols-2 gap-3">
            {time("fromMinute", p.from, HOURS.slice(0, 24))}
            {time("toMinute", p.to, HOURS.slice(1))}
          </div>
          <DialogFooter>
            <Button type="submit" disabled={pending}>
              {p.save}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** «النهاردة: 12 من 100 — 4 في الدقيقة…», the line of numbers on a phone's card. */
export function PhoneNumbers({ phone }: { phone: PhoneView }) {
  const { t, locale } = useI18n();
  const p = t.phones;
  const hour = (m: number) => (m % 1440 === 0 ? p.midnight : formatMinute(m, locale));
  return (
    <ul className="flex flex-wrap gap-x-4 gap-y-1 text-sm text-muted-foreground">
      <li>{interpolate(p.today, { sent: formatNumber(phone.sentToday, locale), max: formatNumber(phone.perDay, locale) })}</li>
      <li>{interpolate(p.pace, { count: formatNumber(phone.perMinute, locale) })}</li>
      <li>{interpolate(p.hours, { from: hour(phone.fromMinute), to: hour(phone.toMinute) })}</li>
    </ul>
  );
}
