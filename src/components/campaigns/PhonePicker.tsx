"use client";

import { useId } from "react";
import { formatNumber } from "@/i18n/format";
import { useI18n } from "@/i18n/I18nProvider";
import { interpolate } from "@/i18n/interpolate";
import { shownNumber, type CampaignPhone } from "@/lib/whatsapp/phones";
import { PhoneBlockText } from "./PhoneBlockText";

/** What stops a phone for longer than the moment, worth knowing before picking it. */
const WORTH_SAYING: readonly (CampaignPhone["block"])[] = ["unlinked", "stopped", "off", "dayLimit"];

/** Which of the branch's phones a campaign is sent from: null for all of them, later ones too. */
export function PhonePicker({
  phones,
  value,
  onChange,
}: {
  phones: CampaignPhone[];
  value: string[] | null;
  onChange: (value: string[] | null) => void;
}) {
  const { t, locale } = useI18n();
  const p = t.phonePicker;
  const uid = useId();
  const toggle = (id: string, on: boolean) =>
    onChange(phones.filter((x) => (x.id === id ? on : value?.includes(x.id))).map((x) => x.id));

  return (
    <fieldset className="flex flex-col gap-2">
      <legend className="mb-1 font-bold">{p.title}</legend>
      <p className="text-xs text-muted-foreground">{p.hint}</p>
      <label className="flex min-h-9 items-center gap-2 text-sm">
        <input type="radio" name={`${uid}-which`} className="size-4 accent-primary" checked={value === null} onChange={() => onChange(null)} />
        <span>
          {p.all} <span className="text-muted-foreground">({p.allHint})</span>
        </span>
      </label>
      <label className="flex min-h-9 items-center gap-2 text-sm">
        <input
          type="radio"
          name={`${uid}-which`}
          className="size-4 accent-primary"
          checked={value !== null}
          onChange={() => onChange(phones.filter((x) => x.block !== "unlinked").map((x) => x.id))}
        />
        <span>{p.some}</span>
      </label>
      {value !== null && (
        <ul className="flex flex-col gap-1 ps-6">
          {phones.map((phone) => (
            <li key={phone.id}>
              <label className="flex min-h-9 flex-wrap items-center gap-x-2 text-sm">
                <input
                  type="checkbox"
                  className="size-4 accent-primary"
                  checked={value.includes(phone.id)}
                  onChange={(e) => toggle(phone.id, e.target.checked)}
                />
                <bdi className="font-medium">{phone.label}</bdi>
                {phone.mobile && (
                  <span dir="ltr" className="tabular-nums text-muted-foreground">
                    {shownNumber(phone.mobile)}
                  </span>
                )}
                <span className="text-xs text-muted-foreground">
                  {WORTH_SAYING.includes(phone.block) ? (
                    <PhoneBlockText phone={phone} />
                  ) : (
                    interpolate(p.today, { sent: formatNumber(phone.sentToday, locale), max: formatNumber(phone.perDay, locale) })
                  )}
                </span>
              </label>
            </li>
          ))}
        </ul>
      )}
    </fieldset>
  );
}
