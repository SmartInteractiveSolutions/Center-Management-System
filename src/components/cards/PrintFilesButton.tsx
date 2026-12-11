"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import Link from "next/link";
import { DownloadIcon, FileCheckIcon, FileDownIcon, Loader2Icon, PrinterIcon } from "lucide-react";
import { toast } from "sonner";
import { getBatchPrintDataAction } from "@/app/[lang]/(admin)/admin/cards/actions";
import { Button } from "@/components/ui/button";
import { localizePath } from "@/i18n/config";
import { formatError } from "@/i18n/format-error";
import { formatNumber } from "@/i18n/format";
import { useI18n } from "@/i18n/I18nProvider";
import { interpolate, isolate } from "@/i18n/interpolate";
import type { ActionResult } from "@/lib/action-result";
import type { ErrorPayload } from "@/lib/errors";
import type { BranchCard, PrintFile, PrintProgress } from "@/lib/cards/print-files";
import type { BatchPrintData } from "@/server/students/cards";

/** The builder (pdf-lib, the codes, the artwork) loads only when a file is asked for. */
const loadBuilder = () => import("@/lib/cards/print-files");

/**
 * A branch detail every card prints, missing (no phone, no address) or unprintable (an
 * address too long for the band): nothing is built until it's fixed in Branches.
 */
export type MissingDetail = "phone" | "address" | "addressTooLong";

export type PrintOutcome =
  | { kind: "failed"; error: ErrorPayload }
  | { kind: "noBranchPhone" }
  | { kind: "noBranchAddress" }
  | { kind: "addressTooLong" }
  | { kind: "files"; files: PrintFile[] };

const MISSING_OF = { noBranchPhone: "phone", noBranchAddress: "address", addressTooLong: "addressTooLong" } as const;

type CardContact = Pick<
  BatchPrintData,
  "branchName" | "branchPhone" | "branchPhones" | "branchAddress" | "loginUrl" | "linksUrl"
>;

/**
 * The branch's details as the builder needs them, or which one is missing: every front
 * prints the phones and the address, and the back the first phone.
 */
function branchCard(data: CardContact): BranchCard | "phone" | "address" {
  const { branchPhone, branchAddress } = data;
  if (!branchPhone || data.branchPhones.length === 0) return "phone";
  if (!branchAddress) return "address";
  const { branchName, branchPhones, loginUrl, linksUrl } = data;
  return { branchName, branchPhone, branchPhones, branchAddress, loginUrl, linksUrl };
}

const MISSING_OUTCOME = { phone: { kind: "noBranchPhone" }, address: { kind: "noBranchAddress" } } as const;

/**
 * Builds a batch's files: all of them (`back.pdf`, the `front-….pdf` parts, `ids.csv`, in
 * that order), or only `proof.pdf`. A branch without a phone or an address stops before the
 * builder is even loaded. `load` is the builder's loader, replaceable in tests.
 */
export async function prepareBatchPrint(
  batchId: string,
  mode: "batch" | "proof",
  onProgress: (p: PrintProgress) => void,
  load: typeof loadBuilder = loadBuilder,
): Promise<PrintOutcome> {
  const res = await getBatchPrintDataAction(batchId);
  if (!res.ok) return { kind: "failed", error: res.error };
  const card = branchCard(res.data);
  if (typeof card === "string") return MISSING_OUTCOME[card];
  const builder = await load();
  const data = { ...res.data, ...card };
  try {
    if (mode === "proof") return { kind: "files", files: [await builder.buildProofFile(batchId, data)] };
    return { kind: "files", files: await builder.buildBatchFiles(batchId, data, onProgress) };
  } catch (err) {
    // Only the artwork can tell: it lays the address out in the card's own font.
    if (err instanceof builder.AddressTooLongError) return { kind: "addressTooLong" };
    throw err;
  }
}

/** Saves one file straight away: a proof or a reprint is a single download. */
function saveNow(file: PrintFile): void {
  const url = URL.createObjectURL(file.blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = file.name;
  document.body.append(a);
  a.click();
  a.remove();
  // Revoked later: the download may still be reading it.
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

export type FileLink = { name: string; url: string };

/**
 * The built files as links, one click per file: a click is a user gesture, so the browser
 * never holds back a burst of downloads, and any file can be saved again.
 */
export function PrintFileList({ files, label, onClose }: { files: FileLink[]; label: string; onClose: () => void }) {
  const { t } = useI18n();
  return (
    <div role="region" aria-label={label} className="flex w-full flex-col gap-2 rounded-lg bg-muted p-3">
      <ol className="grid gap-1 text-sm">
        {files.map((f) => (
          <li key={f.name}>
            <a
              href={f.url}
              download={f.name}
              className="inline-flex items-center gap-2 font-bold underline underline-offset-4"
            >
              <FileDownIcon aria-hidden className="size-4" />
              <bdi dir="ltr">{f.name}</bdi>
            </a>
          </li>
        ))}
      </ol>
      <Button variant="ghost" size="sm" className="self-start" onClick={onClose}>
        {t.cards.closeFiles}
      </Button>
    </div>
  );
}

/**
 * The branch has no phone or no address, which every card prints, or an address too long
 * for the card: nothing is built, and here is where to fix it.
 */
export function BranchDetailMissingNote({ missing }: { missing: MissingDetail }) {
  const { t, locale } = useI18n();
  const text = {
    phone: t.cards.branchPhoneMissing,
    address: t.cards.branchAddressMissing,
    addressTooLong: t.cards.branchAddressTooLong,
  }[missing];
  return (
    <p role="alert" className="text-sm text-destructive">
      {text}{" "}
      <Link href={localizePath(locale, "/admin/branches")} className="font-bold underline underline-offset-4">
        {t.cards.branchesLink}
      </Link>
    </p>
  );
}

/** Runs one build at a time: busy state, a live progress line, and the missing-detail note. */
function usePrintJob() {
  const { t } = useI18n();
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("");
  const [missing, setMissing] = useState<MissingDetail | null>(null);

  async function run(job: () => Promise<string | null>) {
    setBusy(true);
    setMissing(null);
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
  return { busy, status, setStatus, missing, setMissing, run };
}

/** The button, its progress line, then whatever the last build left: the note or the file list. */
function PrintShell({
  label,
  ariaLabel,
  icon,
  busy,
  status,
  missing,
  onClick,
  children,
}: {
  label: string;
  ariaLabel: string;
  icon: ReactNode;
  busy: boolean;
  status: string;
  missing: MissingDetail | null;
  onClick: () => void;
  children?: ReactNode;
}) {
  return (
    <div className="flex max-w-xs flex-col items-end gap-1">
      <Button variant="outline" size="sm" aria-label={ariaLabel} disabled={busy} onClick={onClick}>
        {busy ? <Loader2Icon aria-hidden className="animate-spin" /> : icon}
        {label}
      </Button>
      <p role="status" aria-live="polite" className="text-xs text-muted-foreground">
        {busy ? status : ""}
      </p>
      {missing && <BranchDetailMissingNote missing={missing} />}
      {children}
    </div>
  );
}

/**
 * «نزّل ملفات الطباعة» for a batch: builds `back.pdf`, the fronts in parts of 500 and
 * `ids.csv` («part 3 of 10» as it goes), then lists them to save one by one. `mode:
 * "proof"` saves `proof.pdf` straight away: the back and the first four fronts, with cut
 * guides. A branch without a phone or an address builds nothing.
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
  const [links, setLinks] = useState<FileLink[] | null>(null);

  // The list's object URLs live until it closes, or the page leaves.
  const shown = useRef<FileLink[] | null>(null);
  const revoke = (list: FileLink[] | null) => list?.forEach((f) => URL.revokeObjectURL(f.url));
  const showLinks = (next: FileLink[] | null) => {
    revoke(shown.current);
    shown.current = next;
    setLinks(next);
  };
  useEffect(() => () => revoke(shown.current), []);

  const progressText = (p: PrintProgress) =>
    p.step === "back"
      ? s.progressBack
      : p.step === "ids"
        ? s.progressIds
        : interpolate(s.progressPart, { n: formatNumber(p.n, locale), total: formatNumber(p.total, locale) });

  const onClick = () =>
    job.run(async () => {
      if (mode === "batch") showLinks(null);
      job.setStatus(mode === "proof" ? s.progressProof : s.progressBack);
      const outcome = await prepareBatchPrint(batchId, mode, (p) => job.setStatus(progressText(p)));
      if (outcome.kind === "failed") {
        toast.error(formatError(t.errors, locale, outcome.error));
        return null;
      }
      if (outcome.kind !== "files") {
        job.setMissing(MISSING_OF[outcome.kind]);
        return null;
      }
      if (mode === "proof") {
        saveNow(outcome.files[0]);
        return s.proofDownloaded;
      }
      showLinks(outcome.files.map((f) => ({ name: f.name, url: URL.createObjectURL(f.blob) })));
      return interpolate(s.filesReady, { count: formatNumber(outcome.files.length, locale) });
    });

  return (
    <PrintShell
      label={mode === "proof" ? s.proof : s.download}
      ariaLabel={interpolate(mode === "proof" ? s.proofLabel : s.downloadLabel, range)}
      icon={mode === "proof" ? <FileCheckIcon aria-hidden /> : <DownloadIcon aria-hidden />}
      busy={job.busy}
      status={job.status}
      missing={job.missing}
      onClick={onClick}
    >
      {links && (
        <PrintFileList files={links} label={interpolate(s.filesListLabel, range)} onClose={() => showLinks(null)} />
      )}
    </PrintShell>
  );
}

/** What a single card's file needs; a null phone or address means the branch has none yet. */
export type SingleCardData = CardContact & { code: string };

/**
 * The card's data, given now, or `load`ed fresh at the click (the profile's current card);
 * `code` then only names the card in the button's label. `onPrinted` runs once the file is
 * built and saved (to record the reprint); it reports its own failures.
 */
export type PrintSingleCardProps = (
  | (SingleCardData & { load?: undefined })
  | ({ load: () => Promise<ActionResult<SingleCardData>>; code?: string } & { [K in keyof CardContact]?: undefined })
) & { onPrinted?: () => Promise<void> };

/**
 * Reprints one card: `card-M-000123.pdf`, its front, then the back. A branch without a phone
 * or an address builds nothing and says where to add it.
 */
export function PrintSingleCardButton(props: PrintSingleCardProps) {
  const { t, locale } = useI18n();
  const s = t.cards;
  const job = usePrintJob();
  const { code, onPrinted } = props;

  const onClick = () =>
    job.run(async () => {
      let data: SingleCardData;
      if (props.load) {
        const res = await props.load();
        if (!res.ok) {
          toast.error(formatError(t.errors, locale, res.error));
          return null;
        }
        data = res.data;
      } else {
        data = props;
      }
      const card = branchCard(data);
      if (typeof card === "string") {
        job.setMissing(card);
        return null;
      }
      job.setStatus(s.progressCard);
      const builder = await loadBuilder();
      try {
        saveNow(await builder.buildSingleCardFile({ code: data.code, ...card }));
      } catch (err) {
        if (!(err instanceof builder.AddressTooLongError)) throw err;
        job.setMissing("addressTooLong");
        return null;
      }
      try {
        await onPrinted?.();
      } catch {
        // The file is saved: a failed follow-up never turns that into "the build failed".
      }
      return s.cardDownloaded;
    });

  return (
    <PrintShell
      label={s.printCard}
      ariaLabel={code ? interpolate(s.printCardLabel, { code: isolate(code) }) : s.printCard}
      icon={<PrinterIcon aria-hidden />}
      busy={job.busy}
      status={job.status}
      missing={job.missing}
      onClick={onClick}
    />
  );
}
