"use client";

import { useState, type ReactNode } from "react";
import Link from "next/link";
import { DownloadIcon, FileCheckIcon, Loader2Icon, PrinterIcon } from "lucide-react";
import { toast } from "sonner";
import { getBatchPrintDataAction } from "@/app/[lang]/(admin)/admin/cards/actions";
import { Button } from "@/components/ui/button";
import { localizePath } from "@/i18n/config";
import { formatError } from "@/i18n/format-error";
import { formatNumber } from "@/i18n/format";
import { useI18n } from "@/i18n/I18nProvider";
import { interpolate, isolate } from "@/i18n/interpolate";
import type { PrintProgress } from "@/lib/cards/print-files";

/** The builder (pdf-lib, the codes, the artwork) loads only when a file is asked for. */
const loadBuilder = () => import("@/lib/cards/print-files");

/** Runs one build at a time: busy state, a live progress line, and the missing-phone note. */
function usePrintJob() {
  const { t } = useI18n();
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("");
  const [phoneMissing, setPhoneMissing] = useState(false);

  async function run(job: () => Promise<string | null>) {
    setBusy(true);
    setPhoneMissing(false);
    try {
      const done = await job();
      if (done) toast.success(done);
    } catch {
      toast.error(t.cards.buildFailed);
    } finally {
      setBusy(false);
      setStatus("");
    }
  }
  return { busy, status, setStatus, phoneMissing, setPhoneMissing, run };
}

/** The button, its progress line and, when the branch has no phone, the note with a link to Branches. */
function PrintShell({
  label,
  ariaLabel,
  icon,
  busy,
  status,
  hint,
  phoneMissing,
  onClick,
}: {
  label: string;
  ariaLabel: string;
  icon: ReactNode;
  busy: boolean;
  status: string;
  hint?: string;
  phoneMissing: boolean;
  onClick: () => void;
}) {
  const { t, locale } = useI18n();
  return (
    <div className="flex max-w-xs flex-col items-end gap-1">
      <Button variant="outline" size="sm" aria-label={ariaLabel} disabled={busy} onClick={onClick}>
        {busy ? <Loader2Icon aria-hidden className="animate-spin" /> : icon}
        {label}
      </Button>
      <p role="status" aria-live="polite" className="text-xs text-muted-foreground">
        {busy ? status : ""}
      </p>
      {busy && hint && <p className="text-xs text-muted-foreground">{hint}</p>}
      {phoneMissing && (
        <p role="alert" className="text-sm text-destructive">
          {t.cards.branchPhoneMissing}{" "}
          <Link href={localizePath(locale, "/admin/branches")} className="font-bold underline underline-offset-4">
            {t.cards.branchPhoneLink}
          </Link>
        </p>
      )}
    </div>
  );
}

/**
 * «نزّل ملفات الطباعة» for a batch: `front.pdf`, the backs in parts of 500, then `ids.csv`,
 * with «part 3 of 10» as it goes. `mode: "proof"` saves only `proof.pdf`: the front and the
 * first four backs, with cut guides. A branch without a phone builds nothing.
 */
export function PrintFilesButton({
  batchId,
  mode,
  firstCode,
  lastCode,
}: {
  batchId: string;
  mode: "batch" | "proof";
  firstCode: string;
  lastCode: string;
}) {
  const { t, locale } = useI18n();
  const s = t.cards;
  const job = usePrintJob();
  const range = { first: isolate(firstCode), last: isolate(lastCode) };

  const progressText = (p: PrintProgress) =>
    p.step === "front"
      ? s.progressFront
      : p.step === "ids"
        ? s.progressIds
        : interpolate(s.progressPart, { n: formatNumber(p.n, locale), total: formatNumber(p.total, locale) });

  const onClick = () =>
    job.run(async () => {
      job.setStatus(mode === "proof" ? s.progressProof : s.progressFront);
      const res = await getBatchPrintDataAction(batchId);
      if (!res.ok) {
        toast.error(formatError(t.errors, locale, res.error));
        return null;
      }
      const { branchPhone } = res.data;
      if (!branchPhone) {
        job.setPhoneMissing(true);
        return null;
      }
      const builder = await loadBuilder();
      const data = { ...res.data, branchPhone };
      if (mode === "proof") {
        await builder.downloadProof(data);
        return s.proofDownloaded;
      }
      await builder.downloadBatchFiles(data, (p) => job.setStatus(progressText(p)));
      return s.downloaded;
    });

  return (
    <PrintShell
      label={mode === "proof" ? s.proof : s.download}
      ariaLabel={interpolate(mode === "proof" ? s.proofLabel : s.downloadLabel, range)}
      icon={mode === "proof" ? <FileCheckIcon aria-hidden /> : <DownloadIcon aria-hidden />}
      busy={job.busy}
      status={job.status}
      hint={mode === "batch" ? s.severalDownloads : undefined}
      phoneMissing={job.phoneMissing}
      onClick={onClick}
    />
  );
}

/** Reprints one card: `card-M-000123.pdf`, its front and back. */
export function PrintSingleCardButton({
  code,
  branchName,
  branchPhone,
}: {
  code: string;
  branchName: string;
  branchPhone: string | null;
}) {
  const { t } = useI18n();
  const s = t.cards;
  const job = usePrintJob();

  const onClick = () =>
    job.run(async () => {
      if (!branchPhone) {
        job.setPhoneMissing(true);
        return null;
      }
      job.setStatus(s.progressFront);
      const builder = await loadBuilder();
      await builder.downloadSingleCard({ code, branchName, branchPhone });
      return s.cardDownloaded;
    });

  return (
    <PrintShell
      label={s.printCard}
      ariaLabel={interpolate(s.printCardLabel, { code: isolate(code) })}
      icon={<PrinterIcon aria-hidden />}
      busy={job.busy}
      status={job.status}
      phoneMissing={job.phoneMissing}
      onClick={onClick}
    />
  );
}
