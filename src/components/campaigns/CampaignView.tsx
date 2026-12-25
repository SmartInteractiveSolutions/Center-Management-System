"use client";

import { FileIcon, ImageIcon, VideoIcon } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useTransition } from "react";
import { toast } from "sonner";
import {
  cancelCampaignAction,
  deleteCampaignAction,
  nudgeCampaignAction,
  pauseCampaignAction,
  resendFailedAction,
  startCampaignAction,
} from "@/app/[lang]/(admin)/admin/campaigns/actions";
import { ConfirmDialog } from "@/components/forms/ConfirmDialog";
import { Button } from "@/components/ui/button";
import type { CampaignPauseReason, CampaignStatus } from "@/db/schema/campaigns";
import { localizePath } from "@/i18n/config";
import { formatDate, formatNumber } from "@/i18n/format";
import { formatError } from "@/i18n/format-error";
import { useI18n } from "@/i18n/I18nProvider";
import { interpolate } from "@/i18n/interpolate";
import type { ActionResult } from "@/lib/action-result";
import { statusesOf } from "@/lib/campaigns/shown-status";
import type { CampaignPhone } from "@/lib/whatsapp/phones";
import type { CampaignMedia, RecipientCounts } from "@/server/campaigns/campaigns";
import { CampaignStatusBadge } from "./CampaignStatusBadge";
import { CampaignPhones } from "./CampaignPhones";
import { ResendDialog } from "./ResendDialog";

/** How often the page refreshes while the campaign is sending. */
export const REFRESH_MS = 10_000;

export type CampaignViewData = {
  id: string;
  name: string;
  status: CampaignStatus;
  message: string;
  /** In sending order. */
  attachments: CampaignMedia[];
  counts: RecipientCounts;
  total: number;
  createdAt: Date;
  startedAt: Date | null;
  finishedAt: Date | null;
  /** Why it paused itself; null for a pause by hand. */
  pausedReason: CampaignPauseReason | null;
  /** The failed numbers whose message may have arrived all the same. */
  failedUnclear: number;
  /** Of those, the ones that can't be sent to again yet. */
  unclearTooSoon: number;
  /** The branch's phones. */
  phones: CampaignPhone[];
  /** The ones it is sent from; null for all of them. */
  phoneIds: string[] | null;
};

export type CampaignRights = { add: boolean; edit: boolean; delete: boolean };

/** Which buttons the campaign's state and the viewer's rights allow. */
export function campaignActions(status: CampaignStatus, rights: CampaignRights) {
  return {
    start: status === "draft" && rights.add,
    resume: status === "paused" && rights.edit,
    resend: (status === "sending" || status === "paused" || status === "done") && rights.edit,
    pause: status === "sending" && rights.edit,
    cancel: (status === "draft" || status === "sending" || status === "paused") && rights.edit,
    delete: (status === "draft" || status === "done" || status === "cancelled") && rights.delete,
  };
}

/**
 * One campaign: its state (and, when it paused itself, why), counts, a progress bar, the
 * phones it is sent from, the message and attachment, and the buttons its state and the viewer's
 * rights allow. While it is sending, the page refreshes every 10 seconds.
 */
export function CampaignView({ campaign, rights }: { campaign: CampaignViewData; rights: CampaignRights }) {
  const { t, locale } = useI18n();
  const c = t.campaigns;
  const router = useRouter();
  const [pending, start] = useTransition();
  const { id, status } = campaign;

  // `queued`: handed to the old service, given up on by the nudge below.
  const { sending: inSend, queued } = campaign.counts;
  const live = status === "sending" || queued + inSend > 0;

  useEffect(() => {
    if (!live) return;
    // Sending goes on by itself; this only closes numbers whose computer went silent.
    void nudgeCampaignAction(id);
    const timer = setInterval(() => {
      router.refresh();
      void nudgeCampaignAction(id);
    }, REFRESH_MS);
    return () => clearInterval(timer);
  }, [id, live, router]);

  const run = (action: (id: string) => Promise<ActionResult>, done: string, after?: () => void) =>
    start(async () => {
      const res = await action(id);
      if (!res.ok) {
        toast.error(formatError(t.errors, locale, res.error));
        return;
      }
      toast.success(done);
      if (after) after();
      else router.refresh();
    });

  const resend = (unclear: number | null) =>
    start(async () => {
      const res = await resendFailedAction(id, unclear);
      if (!res.ok) {
        toast.error(formatError(t.errors, locale, res.error));
        router.refresh(); // the numbers may have changed since the page was shown
        return;
      }
      toast.success(interpolate(c.resent, { count: formatNumber(res.data.count, locale) }));
      router.refresh();
    });

  const allowed = campaignActions(status, rights);
  // A phone still has some in hand: deleting would lose their results (and their files).
  if (queued + inSend > 0) allowed.delete = false;
  const disabled = pending;
  const failed = campaign.counts.failed + campaign.counts.unconfirmed;
  const refused = failed - campaign.failedUnclear;
  const unclear = campaign.failedUnclear - campaign.unclearTooSoon;
  const hasFailed = allowed.resend && failed > 0;
  const filesGone = campaign.attachments.some((a) => !a.url);
  const canResend = hasFailed && !filesGone;
  /** A paused campaign carries on to whoever was still waiting. */
  const alsoWaiting = status === "paused" && campaign.counts.pending > 0;
  const processed = campaign.counts.sent + failed + campaign.counts.skipped;
  const percent = campaign.total > 0 ? Math.round((processed / campaign.total) * 100) : 0;

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-center gap-2">
        <h1 className="me-auto text-2xl font-black">
          <bdi>{campaign.name}</bdi>
        </h1>
        <CampaignStatusBadge status={status} label={c.status[status]} />
      </div>

      <section className="flex flex-col gap-4 rounded-xl bg-card p-4 ring-1 ring-foreground/10">
        {status === "paused" && campaign.pausedReason && (
          <p role="status" className="rounded-lg bg-destructive/10 px-3 py-2 text-sm font-medium text-destructive">
            {c.pauseReasons[campaign.pausedReason]}
          </p>
        )}
        <p className="font-medium">
          {interpolate(c.progress, {
            sent: formatNumber(campaign.counts.sent, locale),
            total: formatNumber(campaign.total, locale),
          })}
        </p>
        <div
          role="progressbar"
          aria-label={c.progressLabel}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={percent}
          className="h-2 w-full overflow-hidden rounded-full bg-muted"
        >
          <div className="h-full rounded-full bg-primary transition-[width]" style={{ width: `${percent}%` }} />
        </div>
        <dl className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-[repeat(auto-fit,minmax(6rem,1fr))]">
          {statusesOf(campaign.counts).map((s) => (
            <div key={s} className="rounded-lg bg-muted/50 p-3">
              <dt className="text-xs text-muted-foreground">{c.recipientStatus[s]}</dt>
              <dd className={`text-lg font-bold tabular-nums ${s === "failed" && campaign.counts.failed > 0 ? "text-destructive" : ""}`}>
                {formatNumber(campaign.counts[s], locale)}
              </dd>
            </div>
          ))}
        </dl>
        {campaign.counts.unconfirmed > 0 && <p className="text-sm text-muted-foreground">{c.unconfirmedNote}</p>}
        <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
          <dt className="text-muted-foreground">{c.createdAt}</dt>
          <dd>{formatDate(campaign.createdAt, locale)}</dd>
          {campaign.startedAt && (
            <>
              <dt className="text-muted-foreground">{c.startedAt}</dt>
              <dd>{formatDate(campaign.startedAt, locale)}</dd>
            </>
          )}
          {campaign.finishedAt && (
            <>
              <dt className="text-muted-foreground">{c.finishedAt}</dt>
              <dd>{formatDate(campaign.finishedAt, locale)}</dd>
            </>
          )}
        </dl>
        {live && <p className="text-xs text-muted-foreground">{c.autoRefresh}</p>}

        {hasFailed && filesGone && <p className="text-sm text-muted-foreground">{c.resendFilesGone}</p>}

        {canResend && campaign.unclearTooSoon > 0 && <p className="text-sm text-muted-foreground">{c.resendTooSoon}</p>}

        {(allowed.start || allowed.resume || canResend || allowed.pause || allowed.cancel || allowed.delete) && (
          <div className="flex flex-wrap gap-2">
            {allowed.start && (
              <Button type="button" disabled={disabled} onClick={() => run(startCampaignAction, c.started)}>
                {c.start}
              </Button>
            )}
            {allowed.resume && (
              <Button type="button" disabled={disabled} onClick={() => run(startCampaignAction, c.resumed)}>
                {c.resume}
              </Button>
            )}
            {canResend && refused > 0 && (
              <ResendDialog kind="refused" count={refused} alsoWaiting={alsoWaiting} disabled={disabled} onConfirm={() => resend(null)} />
            )}
            {allowed.pause && (
              <Button type="button" variant="outline" disabled={disabled} onClick={() => run(pauseCampaignAction, c.paused)}>
                {c.pause}
              </Button>
            )}
            {canResend && unclear > 0 && (
              <ResendDialog kind="unclear" count={unclear} alsoWaiting={alsoWaiting} disabled={disabled} onConfirm={() => resend(unclear)} />
            )}
            {allowed.cancel && (
              <ConfirmDialog
                title={c.cancelTitle}
                body={c.cancelBody}
                confirmLabel={c.cancel}
                destructive
                onConfirm={() => run(cancelCampaignAction, c.cancelled)}
              >
                <Button type="button" variant="outline" disabled={disabled}>
                  {c.cancel}
                </Button>
              </ConfirmDialog>
            )}
            {allowed.delete && (
              <ConfirmDialog
                title={c.deleteTitle}
                body={c.deleteBody}
                confirmLabel={c.delete}
                destructive
                onConfirm={() =>
                  run(deleteCampaignAction, c.deleted, () => router.push(localizePath(locale, "/admin/campaigns")))
                }
              >
                <Button type="button" variant="destructive" disabled={disabled}>
                  {c.delete}
                </Button>
              </ConfirmDialog>
            )}
          </div>
        )}
      </section>

      {(status === "draft" || status === "sending" || status === "paused") && (
        <CampaignPhones
          campaignId={id}
          phones={campaign.phones}
          phoneIds={campaign.phoneIds}
          waiting={status === "sending" && campaign.counts.pending > 0}
          canEdit={rights.edit}
        />
      )}

      <section aria-labelledby="campaign-message-heading" className="flex flex-col gap-3 rounded-xl bg-card p-4 ring-1 ring-foreground/10">
        <h2 id="campaign-message-heading" className="text-lg font-bold">
          {c.messageTitle}
        </h2>
        <bdi className="block whitespace-pre-wrap break-words text-sm">{campaign.message}</bdi>
        {campaign.attachments.length > 0 && <AttachmentList attachments={campaign.attachments} />}
      </section>
    </div>
  );
}

const KIND_ICONS = { image: ImageIcon, video: VideoIcon, file: FileIcon } as const;

/** The attachments in sending order: each one's kind (icon and word) and its file name, a link until
 * the file is deleted from storage (after the campaign finished). */
function AttachmentList({ attachments }: { attachments: CampaignMedia[] }) {
  const { t } = useI18n();
  const c = t.campaigns;
  return (
    <div className="flex flex-col gap-2">
      <h3 className="text-sm font-medium text-muted-foreground">{c.attachmentTitle}</h3>
      <ol className="flex flex-col gap-1.5">
        {attachments.map((a, i) => {
          const Icon = KIND_ICONS[a.kind];
          return (
            <li key={`${i}-${a.url}`} className="flex items-center gap-2 text-sm">
              <Icon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
              <span className="text-muted-foreground">{c.kinds[a.kind]}:</span>
              {a.url ? (
                <a href={a.url} target="_blank" rel="noopener noreferrer" className="min-w-0 truncate underline underline-offset-4">
                  <bdi>{a.fileName}</bdi>
                </a>
              ) : (
                <>
                  <bdi className="min-w-0 truncate">{a.fileName}</bdi>
                  <span className="shrink-0 text-muted-foreground">({c.attachmentGone})</span>
                </>
              )}
            </li>
          );
        })}
      </ol>
    </div>
  );
}
