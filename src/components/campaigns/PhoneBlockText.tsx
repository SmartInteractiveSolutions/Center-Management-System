"use client";

import { formatMinute } from "@/i18n/format";
import { useI18n } from "@/i18n/I18nProvider";
import { interpolate } from "@/i18n/interpolate";
import type { CampaignPhone } from "@/lib/whatsapp/phones";

/** Why a phone isn't sending right now, or that it is ready. */
export function PhoneBlockText({ phone }: { phone: Pick<CampaignPhone, "block" | "fromMinute"> }) {
  const { t, locale } = useI18n();
  const p = t.phonePicker;
  return <>{phone.block ? interpolate(p.blocks[phone.block], { from: formatMinute(phone.fromMinute, locale) }) : p.ready}</>;
}
