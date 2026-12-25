"use client";

import { useState, useTransition } from "react";
import { toast } from "sonner";
import { setCampaignPhonesAction } from "@/app/[lang]/(admin)/admin/campaigns/actions";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { formatNumber } from "@/i18n/format";
import { formatError } from "@/i18n/format-error";
import { useI18n } from "@/i18n/I18nProvider";
import { interpolate } from "@/i18n/interpolate";
import type { CampaignPhone } from "@/lib/whatsapp/phones";
import { PhoneBlockText } from "./PhoneBlockText";
import { PhonePicker } from "./PhonePicker";

/** The phones a campaign is sent from, what each has sent today and what holds it back. */
export function CampaignPhones({
  campaignId,
  phones,
  phoneIds,
  waiting,
  canEdit,
}: {
  campaignId: string;
  phones: CampaignPhone[];
  phoneIds: string[] | null;
  /** Numbers are still waiting to be sent to. */
  waiting: boolean;
  canEdit: boolean;
}) {
  const { t, locale } = useI18n();
  const p = t.phonePicker;
  const used = phones.filter((x) => !phoneIds || phoneIds.includes(x.id));
  return (
    <section aria-labelledby="campaign-phones-heading" className="flex flex-col gap-3 rounded-xl bg-card p-4 ring-1 ring-foreground/10">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="campaign-phones-heading" className="text-lg font-bold">
          {p.sectionTitle}
        </h2>
        {canEdit && phones.length > 0 && <EditPhones campaignId={campaignId} phones={phones} phoneIds={phoneIds} />}
      </div>
      {used.length === 0 ? (
        <p className="text-sm text-destructive">{p.none}</p>
      ) : (
        <>
          {waiting && used.every((x) => x.block) && (
            <p role="status" className="rounded-lg bg-muted/50 px-3 py-2 text-sm">
              {p.waiting}
            </p>
          )}
          <ul className="flex flex-col divide-y divide-border">
            {used.map((phone) => (
              <li key={phone.id} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 py-2 text-sm">
                <span className="flex flex-col">
                  <bdi className="font-medium">{phone.label}</bdi>
                  <span className={phone.block === "stopped" ? "text-destructive" : "text-muted-foreground"}>
                    <PhoneBlockText phone={phone} />
                  </span>
                </span>
                <span className="tabular-nums text-muted-foreground">
                  {interpolate(p.today, { sent: formatNumber(phone.sentToday, locale), max: formatNumber(phone.perDay, locale) })}
                </span>
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}

function EditPhones({ campaignId, phones, phoneIds }: { campaignId: string; phones: CampaignPhone[]; phoneIds: string[] | null }) {
  const { t, locale } = useI18n();
  const p = t.phonePicker;
  const [open, setOpen] = useState(false);
  const [value, setValue] = useState(phoneIds);
  const [pending, start] = useTransition();
  const save = () =>
    start(async () => {
      const res = await setCampaignPhonesAction(campaignId, value);
      if (!res.ok) {
        toast.error(formatError(t.errors, locale, res.error));
        return;
      }
      toast.success(p.saved);
      setOpen(false);
    });
  return (
    <>
      <Button
        type="button"
        variant="outline"
        size="sm"
        onClick={() => {
          setValue(phoneIds);
          setOpen(true);
        }}
      >
        {p.edit}
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-h-[90dvh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{p.editTitle}</DialogTitle>
            <DialogDescription className="sr-only">{p.hint}</DialogDescription>
          </DialogHeader>
          <PhonePicker phones={phones} value={value} onChange={setValue} />
          <DialogFooter>
            <Button type="button" disabled={pending || value?.length === 0} onClick={save}>
              {p.save}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
