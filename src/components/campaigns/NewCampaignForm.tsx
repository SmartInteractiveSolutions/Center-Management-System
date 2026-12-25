"use client";

import { upload } from "@vercel/blob/client";
import { ArrowDownIcon, ArrowUpIcon, DownloadIcon, Loader2Icon, PaperclipIcon, XIcon } from "lucide-react";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useId, useMemo, useRef, useState, useTransition, type ChangeEvent } from "react";
import { toast } from "sonner";
import {
  createCampaignAction,
  sendTestMessageAction,
  testResultAction,
} from "@/app/[lang]/(admin)/admin/campaigns/actions";
import { FieldError, fieldErrorId } from "@/components/forms/FieldError";
import { hasFieldError, selectClass } from "@/components/forms/FormField";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { localizePath } from "@/i18n/config";
import { formatNumber } from "@/i18n/format";
import { formatError } from "@/i18n/format-error";
import { useI18n } from "@/i18n/I18nProvider";
import { interpolate, isolate } from "@/i18n/interpolate";
import type { ActionResult } from "@/lib/action-result";
import {
  MAX_ATTACHMENTS,
  MEDIA_FOLDER,
  MEDIA_UPLOAD_ROUTE,
  cleanMimetype,
  mediaKindFor,
  mediaProblem,
  moveItem,
  type MediaKind,
} from "@/lib/campaigns/media";
import { saveBlocker, type NumbersState } from "@/lib/campaigns/builder-state";
import { MESSAGE_MAX, NAME_TOKENS, personalize } from "@/lib/campaigns/message";
import { readSheet, SheetError } from "@/lib/campaigns/read-sheet";
import {
  MAX_RECIPIENTS,
  MAX_TYPED_LINES,
  combineRecipients,
  guessColumns,
  loadInternational,
  type InternationalParser,
  type SheetTable,
  type SkippedRow,
} from "@/lib/campaigns/recipients";
import { partCount } from "@/lib/campaigns/parts";
import { sendingEstimate, type CampaignPhone } from "@/lib/whatsapp/phones";
import type { TestResult } from "@/server/campaigns/campaigns";
import { PhonePicker } from "./PhonePicker";

/** An uploaded attachment; `id` only keys its row in this page (it isn't sent). */
type Media = { id: string; url: string; kind: MediaKind; mimetype: string; fileName: string };

const withoutIds = (list: Media[]) =>
  list.map((a) => ({ url: a.url, kind: a.kind, mimetype: a.mimetype, fileName: a.fileName }));

type SheetState =
  | { kind: "idle" }
  | { kind: "reading" }
  | { kind: "error"; code: "unsupported" | "empty" | "tooBig" | "failed" }
  | { kind: "ready"; table: SheetTable };

/** Rows of the removed list shown in the page; the rest are counted. */
const SKIPPED_SHOWN = 200;

/** The typed box is read this long after the last keystroke. */
const TYPED_DEBOUNCE_MS = 300;

/** How often a test message is asked after. The server gives it up after a few minutes. */
const TEST_POLL_MS = 2000;

/** A file name that is safe as a Blob path: no folders, no odd characters, not too long. */
function blobName(name: string): string {
  const dot = name.lastIndexOf(".");
  const ext = dot > 0 ? name.slice(dot + 1).replace(/[^a-z0-9]/gi, "").slice(0, 10).toLowerCase() : "";
  const base = (dot > 0 ? name.slice(0, dot) : name).replace(/[^\w.-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60);
  return `${base || "file"}${ext ? `.${ext}` : ""}`;
}

/**
 * Asks the upload route whether Vercel Blob is set up: it answers 503 without the token
 * (an empty request is refused before any token is made).
 */
async function blobIsMissing(): Promise<boolean> {
  try {
    const res = await fetch(MEDIA_UPLOAD_ROUTE, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    });
    return res.status === 503;
  } catch {
    return false;
  }
}

/**
 * The campaign builder, all on one page: name → numbers file (read here in the browser) and/or
 * typed numbers → columns → what was kept and removed → message with a name placeholder and a live preview →
 * optional attachment (straight to Vercel Blob) → the phones to send from → a test send → save as a
 * draft or save and start.
 */
export function NewCampaignForm({
  centerId,
  phones,
  blobReady,
}: {
  centerId: string;
  phones: CampaignPhone[];
  blobReady: boolean;
}) {
  const { t, locale } = useI18n();
  const c = t.campaigns;
  const uid = useId();
  const router = useRouter();
  const messageRef = useRef<HTMLTextAreaElement>(null);

  const [name, setName] = useState("");
  const [sheet, setSheet] = useState<SheetState>({ kind: "idle" });
  const [cols, setCols] = useState<{ phone: number | null; name: number | null }>({ phone: null, name: null });
  const [typedText, setTypedText] = useState("");
  const [typed, setTyped] = useState("");
  // Numbers from abroad are read by libphonenumber-js, loaded only once there are numbers to
  // read. If it can't be loaded, the list is read without it (Egyptian numbers still work).
  const [intl, setIntl] = useState<{ parse: InternationalParser } | null>(null);
  const [numbers, setNumbers] = useState<NumbersState>("idle");
  const [message, setMessage] = useState("");
  const [attachments, setAttachments] = useState<Media[]>([]);
  const attachmentIds = useRef(0);
  const [makingTemplate, setMakingTemplate] = useState(false);
  const [progress, setProgress] = useState<number | null>(null);
  const [blobMissing, setBlobMissing] = useState(!blobReady);
  const [phoneIds, setPhoneIds] = useState<string[] | null>(null);
  const [testMobile, setTestMobile] = useState("");
  const [saveResult, setSaveResult] = useState<ActionResult<unknown> | null>(null);
  const [testResult, setTestResult] = useState<ActionResult<unknown> | null>(null);
  const [test, setTest] = useState<TestResult | null>(null);
  // The test isn't asked after once the page is left.
  const gone = useRef(false);
  useEffect(() => {
    gone.current = false;
    return () => {
      gone.current = true;
    };
  }, []);
  const [saving, startSave] = useTransition();
  const [testing, startTest] = useTransition();

  // The counter follows the typed box a moment after typing stops, not on every key.
  useEffect(() => {
    const timer = setTimeout(() => setTyped(typedText), TYPED_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [typedText]);

  const ensureIntl = useCallback(async (): Promise<InternationalParser | null> => {
    setNumbers((cur) => (cur === "ready" ? cur : "loading"));
    try {
      const parse = await loadInternational();
      setIntl((cur) => cur ?? { parse });
      setNumbers("ready");
      return parse;
    } catch {
      // `loadInternational` tries again on the next call (the next file or keystroke).
      setNumbers("failed");
      return null;
    }
  }, []);

  const built = useMemo(() => {
    const file =
      sheet.kind === "ready" && cols.phone !== null
        ? { table: sheet.table, cols: { phone: cols.phone, name: cols.name } }
        : null;
    if ((!file && !typed.trim()) || numbers === "idle" || numbers === "loading") return null;
    return combineRecipients(file, typed, intl?.parse ?? null);
  }, [sheet, cols, typed, intl, numbers]);
  const recipients = built?.recipients ?? [];
  const uploading = progress !== null;

  const onFile = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setSheet({ kind: "reading" });
    try {
      const [table, parse] = await Promise.all([
        readSheet({ name: file.name, bytes: await file.arrayBuffer() }),
        ensureIntl(),
      ]);
      setCols(guessColumns(table.headers, table.rows, parse));
      setSheet({ kind: "ready", table });
    } catch (err) {
      setSheet({ kind: "error", code: err instanceof SheetError ? err.code : "failed" });
    }
  };

  const onTyped = (value: string) => {
    setTypedText(value);
    if (value.trim() && numbers !== "ready" && numbers !== "loading") void ensureIntl();
  };

  const insertName = () => {
    const token = NAME_TOKENS[locale];
    const el = messageRef.current;
    const from = el?.selectionStart ?? message.length;
    const to = el?.selectionEnd ?? message.length;
    const next = `${message.slice(0, from)}${token}${message.slice(to)}`.slice(0, MESSAGE_MAX);
    setMessage(next);
    requestAnimationFrame(() => {
      if (!el) return;
      el.focus();
      const caret = Math.min(from + token.length, next.length);
      el.setSelectionRange(caret, caret);
    });
  };

  const onAttachment = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file || attachments.length >= MAX_ATTACHMENTS) return;
    if (mediaProblem(file)) {
      toast.error(c.attachmentTooBig);
      return;
    }
    const mimetype = cleanMimetype(file.type);
    const kind = mediaKindFor(mimetype);
    setProgress(0);
    try {
      const blob = await upload(`${MEDIA_FOLDER}${blobName(file.name)}`, file, {
        access: "public",
        handleUploadUrl: MEDIA_UPLOAD_ROUTE,
        clientPayload: JSON.stringify({ kind }),
        contentType: mimetype,
        onUploadProgress: ({ percentage }) => setProgress(Math.round(percentage)),
      });
      const added = { id: `attachment-${++attachmentIds.current}`, url: blob.url, kind, mimetype, fileName: file.name.slice(0, 200) || blobName(file.name) };
      setAttachments((list) => (list.length >= MAX_ATTACHMENTS ? list : [...list, added]));
    } catch {
      if (await blobIsMissing()) setBlobMissing(true);
      else toast.error(c.uploadFailed);
    } finally {
      setProgress(null);
    }
  };

  /** The sample numbers file, made here in the browser (exceljs is loaded only now). */
  const downloadTemplate = async () => {
    setMakingTemplate(true);
    try {
      const { TEMPLATE_FILE_NAME, buildNumbersTemplate } = await import("@/lib/campaigns/template");
      const bytes = await buildNumbersTemplate(c.template, {
        rtl: locale === "ar",
        max: formatNumber(MAX_RECIPIENTS, locale),
      });
      const url = URL.createObjectURL(
        new Blob([bytes], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }),
      );
      const a = document.createElement("a");
      a.href = url;
      a.download = TEMPLATE_FILE_NAME;
      document.body.append(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch {
      toast.error(c.template.downloadFailed);
    } finally {
      setMakingTemplate(false);
    }
  };

  const save = (start: boolean) =>
    startSave(async () => {
      const res = await createCampaignAction(
        { centerId, name, message, recipients, attachments: withoutIds(attachments), phones: phoneIds },
        start,
      );
      setSaveResult(res);
      if (!res.ok) {
        toast.error(formatError(t.errors, locale, res.error));
        return;
      }
      const { id, startError } = res.data;
      if (startError) toast.error(interpolate(c.savedNotStarted, { reason: formatError(t.errors, locale, startError) }));
      else toast.success(start ? c.started : c.savedDraft);
      router.push(localizePath(locale, `/admin/campaigns/${id}`));
    });

  const sendTest = () =>
    startTest(async () => {
      setTest(null);
      const res = await sendTestMessageAction({ centerId, mobile: testMobile, message, attachments: withoutIds(attachments) });
      setTestResult(res);
      if (!res.ok) {
        toast.error(formatError(t.errors, locale, res.error));
        return;
      }
      setTest({ state: "waiting" });
      // The computer that sends it reports back. A look that fails (no internet) is tried again.
      for (;;) {
        await new Promise((resolve) => setTimeout(resolve, TEST_POLL_MS));
        if (gone.current) return;
        const look = await testResultAction(res.data.id).catch(() => null);
        if (gone.current) return;
        if (!look?.ok && look?.error.code === "notFound") return setTest({ state: "failed", why: "unknown", error: null });
        if (look?.ok && look.data.state !== "waiting") return setTest(look.data);
      }
    });

  const headerLabel = (h: string, i: number) => h.trim() || interpolate(c.column, { n: formatNumber(i + 1, locale) });
  const describe = (result: ActionResult<unknown> | null, field: string, hint?: string) =>
    [hasFieldError(result, field) ? fieldErrorId(field) : null, hint ?? null].filter(Boolean).join(" ") || undefined;
  const canSave =
    saveBlocker({
      numbers,
      typing: typed !== typedText,
      recipients: recipients.length,
      tooMany: built?.tooMany ?? false,
      typedCut: built?.typedCut ?? false,
      name,
      message,
      uploading,
      phones: phoneIds,
    }) === null;
  const chosen = phones.filter((p) => !phoneIds || phoneIds.includes(p.id));
  const estimate = sendingEstimate(chosen, recipients.length, partCount(attachments.length));

  return (
    <div className="flex flex-col gap-6">
      <section className="flex flex-col gap-4 rounded-xl bg-card p-4 ring-1 ring-foreground/10">
        <div className="flex flex-col gap-1.5">
          <Label htmlFor={`${uid}-name`}>{c.name}</Label>
          <Input
            id={`${uid}-name`}
            value={name}
            onChange={(e) => setName(e.target.value)}
            maxLength={120}
            required
            autoComplete="off"
            aria-invalid={hasFieldError(saveResult, "name") || undefined}
            aria-describedby={describe(saveResult, "name", `${uid}-name-hint`)}
          />
          <p id={`${uid}-name-hint`} className="text-xs text-muted-foreground">
            {c.nameHint}
          </p>
          <FieldError result={saveResult} name="name" />
        </div>

        <div className="flex flex-col gap-1.5">
          <Label htmlFor={`${uid}-file`}>{c.file}</Label>
          <Input
            id={`${uid}-file`}
            type="file"
            accept=".csv,.xlsx"
            onChange={onFile}
            aria-describedby={`${uid}-file-hint`}
          />
          <p id={`${uid}-file-hint`} className="text-xs text-muted-foreground">
            {interpolate(c.fileHint, { max: formatNumber(MAX_RECIPIENTS, locale) })}
          </p>
          <Button
            type="button"
            variant="link"
            size="sm"
            className="w-fit px-0"
            disabled={makingTemplate}
            onClick={() => void downloadTemplate()}
          >
            {makingTemplate ? <Loader2Icon aria-hidden className="animate-spin" /> : <DownloadIcon aria-hidden />}
            {c.template.download}
          </Button>
          {sheet.kind === "reading" && (
            <p className="flex items-center gap-2 text-sm text-muted-foreground" role="status">
              <Loader2Icon aria-hidden className="size-4 animate-spin" />
              {c.reading}
            </p>
          )}
          {sheet.kind === "error" && (
            <p role="alert" className="text-sm text-destructive">
              {interpolate(c.sheetErrors[sheet.code], { max: formatNumber(MAX_RECIPIENTS, locale) })}
            </p>
          )}
        </div>

        {sheet.kind === "ready" && (
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="flex flex-col gap-1.5">
              <Label htmlFor={`${uid}-phone-col`}>{c.phoneColumn}</Label>
              <select
                id={`${uid}-phone-col`}
                className={selectClass}
                value={cols.phone ?? ""}
                onChange={(e) => setCols((x) => ({ ...x, phone: e.target.value === "" ? null : Number(e.target.value) }))}
              >
                <option value="">{c.chooseColumn}</option>
                {sheet.table.headers.map((h, i) => (
                  <option key={i} value={i}>
                    {headerLabel(h, i)}
                  </option>
                ))}
              </select>
            </div>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor={`${uid}-name-col`}>{c.nameColumn}</Label>
              <select
                id={`${uid}-name-col`}
                className={selectClass}
                value={cols.name ?? ""}
                onChange={(e) => setCols((x) => ({ ...x, name: e.target.value === "" ? null : Number(e.target.value) }))}
              >
                <option value="">{c.noNameColumn}</option>
                {sheet.table.headers.map((h, i) => (
                  <option key={i} value={i}>
                    {headerLabel(h, i)}
                  </option>
                ))}
              </select>
            </div>
          </div>
        )}

        <div className="flex flex-col gap-1.5">
          <Label htmlFor={`${uid}-typed`}>{c.typed}</Label>
          <Textarea
            id={`${uid}-typed`}
            dir="auto"
            value={typedText}
            onChange={(e) => onTyped(e.target.value)}
            rows={5}
            placeholder={c.typedPlaceholder}
            autoComplete="off"
            spellCheck={false}
            aria-describedby={`${uid}-typed-hint`}
          />
          <p id={`${uid}-typed-hint`} className="text-xs text-muted-foreground">
            {interpolate(c.typedHint, { max: formatNumber(MAX_RECIPIENTS, locale) })}
          </p>
        </div>

        {numbers === "loading" && (
          <p className="flex items-center gap-2 text-sm text-muted-foreground" role="status">
            <Loader2Icon aria-hidden className="size-4 animate-spin" />
            {c.readingNumbers}
          </p>
        )}
        {numbers === "failed" && (
          <p role="status" className="text-sm text-muted-foreground">
            {c.numbersLoadFailed}
          </p>
        )}
        {built && <SheetSummary valid={built.recipients.length} skipped={built.skipped} />}
        {built?.typedCut && (
          <p role="alert" className="text-sm text-destructive">
            {interpolate(c.typedTooLong, { max: formatNumber(MAX_TYPED_LINES, locale) })}
          </p>
        )}
        {built?.tooMany && (
          <p role="alert" className="text-sm text-destructive">
            {interpolate(c.tooManyTotal, { max: formatNumber(MAX_RECIPIENTS, locale) })}
          </p>
        )}
      </section>

      <section className="flex flex-col gap-4 rounded-xl bg-card p-4 ring-1 ring-foreground/10">
        <div className="flex flex-col gap-1.5">
          <div className="flex flex-wrap items-end justify-between gap-2">
            <Label htmlFor={`${uid}-message`}>{c.message}</Label>
            <Button type="button" variant="outline" size="sm" onClick={insertName}>
              {c.insertName}
            </Button>
          </div>
          <Textarea
            id={`${uid}-message`}
            ref={messageRef}
            value={message}
            onChange={(e) => setMessage(e.target.value)}
            maxLength={MESSAGE_MAX}
            rows={6}
            required
            aria-invalid={hasFieldError(saveResult, "message") || undefined}
            aria-describedby={describe(saveResult, "message", `${uid}-message-hint`)}
          />
          <p id={`${uid}-message-hint`} className="text-xs text-muted-foreground">
            {interpolate(c.messageHint, { max: formatNumber(MESSAGE_MAX, locale), token: NAME_TOKENS[locale] })}
          </p>
          <FieldError result={saveResult} name="message" />
        </div>
        <div className="flex flex-col gap-1.5 rounded-lg bg-muted/50 p-3">
          <p className="text-xs font-medium text-muted-foreground">{c.preview}</p>
          {message.trim() ? (
            <bdi className="block whitespace-pre-wrap break-words text-sm">
              {personalize(message, recipients[0]?.name ?? null)}
            </bdi>
          ) : (
            <p className="text-sm text-muted-foreground">{c.previewEmpty}</p>
          )}
        </div>

        <AttachmentField
          inputId={`${uid}-attachment`}
          blobMissing={blobMissing}
          attachments={attachments}
          progress={progress}
          onPick={onAttachment}
          onMove={(i, dir) => setAttachments((list) => moveItem(list, i, dir))}
          onRemove={(i) => setAttachments((list) => list.filter((_, j) => j !== i))}
        />
        <FieldError result={saveResult} name="attachments" />
      </section>

      <section className="flex flex-col gap-3 rounded-xl bg-card p-4 ring-1 ring-foreground/10">
        <PhonePicker phones={phones} value={phoneIds} onChange={setPhoneIds} />
        <FieldError result={saveResult} name="phones" />
        {estimate && (
          <p role="status" className="text-sm">
            {interpolate(estimate.days === 1 ? t.phonePicker.estimateDay : t.phonePicker.estimate, {
              perDay: formatNumber(estimate.perDay, locale),
              days: formatNumber(estimate.days, locale),
            })}
          </p>
        )}
      </section>

      <section className="flex flex-col gap-3 rounded-xl bg-card p-4 ring-1 ring-foreground/10">
        <h2 className="font-bold">{c.testTitle}</h2>
        <div className="flex flex-wrap items-end gap-2">
          <div className="flex min-w-48 flex-1 flex-col gap-1.5">
            <Label htmlFor={`${uid}-test`}>{c.testMobile}</Label>
            <Input
              id={`${uid}-test`}
              type="tel"
              inputMode="tel"
              dir="ltr"
              className="text-start"
              value={testMobile}
              onChange={(e) => setTestMobile(e.target.value)}
              maxLength={20}
              autoComplete="off"
              aria-invalid={hasFieldError(testResult, "mobile") || undefined}
              aria-describedby={describe(testResult, "mobile", `${uid}-test-hint`)}
            />
          </div>
          <Button
            type="button"
            variant="outline"
            disabled={testing || uploading || !message.trim() || !testMobile.trim()}
            onClick={sendTest}
          >
            {testing && <Loader2Icon aria-hidden className="animate-spin" />}
            {c.testSend}
          </Button>
        </div>
        <p id={`${uid}-test-hint`} className="text-xs text-muted-foreground">
          {c.testHint}
        </p>
        <FieldError result={testResult} name="mobile" />
        {test && <TestStatus test={test} />}
      </section>

      <div className="flex flex-col gap-2">
        {!built?.recipients.length && <p className="text-sm text-muted-foreground">{c.needRecipients}</p>}
        <div className="flex flex-wrap gap-2">
          <Button type="button" disabled={!canSave || saving} onClick={() => save(true)}>
            {saving && <Loader2Icon aria-hidden className="animate-spin" />}
            {c.saveAndStart}
          </Button>
          <Button type="button" variant="outline" disabled={!canSave || saving} onClick={() => save(false)}>
            {c.saveDraft}
          </Button>
        </div>
      </div>
    </div>
  );
}

/** Where the test message stands. */
export function TestStatus({ test }: { test: TestResult }) {
  const { t } = useI18n();
  const c = t.campaigns;
  if (test.state === "waiting") {
    return (
      <p role="status" className="text-sm text-muted-foreground">
        {c.testWaiting}
      </p>
    );
  }
  if (test.state === "sent") {
    return (
      <p role="status" className="text-sm font-medium">
        {test.phone ? interpolate(c.testSentFrom, { phone: isolate(test.phone) }) : c.testSent}
      </p>
    );
  }
  return (
    <p role="alert" className="text-sm text-destructive">
      {test.why === "noPhone" ? c.testNoPhone : test.why === "unknown" ? c.testUnknown : interpolate(c.testRefused, { reason: isolate(test.error ?? "") })}
    </p>
  );
}

/**
 * «٨٥٠ رقم صالح، ١٢ اتشالوا», with the removed rows (row, value, reason) behind a toggle. A typed
 * line shows as its line number, marked typed.
 */
export function SheetSummary({ valid, skipped }: { valid: number; skipped: SkippedRow[] }) {
  const { t, locale } = useI18n();
  const c = t.campaigns;
  return (
    <div className="flex flex-col gap-2" role="status">
      <p className="font-medium">
        {interpolate(c.summary, { valid: formatNumber(valid, locale), skipped: formatNumber(skipped.length, locale) })}
      </p>
      {skipped.length > 0 && (
        <details className="rounded-lg bg-muted/50 p-3 text-sm">
          <summary className="cursor-pointer">{c.showSkipped}</summary>
          <table className="mt-2 w-full text-start">
            <thead>
              <tr className="text-xs text-muted-foreground">
                <th className="pe-3 text-start font-medium">{c.skippedRow}</th>
                <th className="pe-3 text-start font-medium">{c.skippedValue}</th>
                <th className="text-start font-medium">{c.skippedReason}</th>
              </tr>
            </thead>
            <tbody>
              {skipped.slice(0, SKIPPED_SHOWN).map((s) => (
                <tr key={`${s.typed ? "typed" : "file"}-${s.row}`}>
                  <td className="pe-3 tabular-nums">
                    {s.typed ? interpolate(c.typedLine, { n: formatNumber(s.row, locale) }) : formatNumber(s.row, locale)}
                  </td>
                  <td className="pe-3">
                    <bdi>{s.value}</bdi>
                  </td>
                  <td>{c.reasons[s.reason]}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {skipped.length > SKIPPED_SHOWN && (
            <p className="mt-2 text-muted-foreground">
              {interpolate(c.skippedMore, { count: formatNumber(skipped.length - SKIPPED_SHOWN, locale) })}
            </p>
          )}
        </details>
      )}
    </div>
  );
}

/**
 * The optional attachments (up to 5): the uploaded ones in sending order, each with move up,
 * move down and remove; then a file picker uploading straight to Vercel Blob, with its
 * progress, until the list is full. Without Blob set up, only the note shows.
 */
export function AttachmentField({
  inputId,
  blobMissing,
  attachments,
  progress,
  onPick,
  onMove,
  onRemove,
}: {
  inputId: string;
  blobMissing: boolean;
  attachments: Media[];
  progress: number | null;
  onPick: (e: ChangeEvent<HTMLInputElement>) => void;
  onMove: (i: number, dir: -1 | 1) => void;
  onRemove: (i: number) => void;
}) {
  const { t, locale } = useI18n();
  const c = t.campaigns;
  const max = formatNumber(MAX_ATTACHMENTS, locale);
  const full = attachments.length >= MAX_ATTACHMENTS;
  if (blobMissing) {
    return (
      <div className="flex flex-col gap-1.5">
        <Label>{c.attachment}</Label>
        <p role="note" className="rounded-lg bg-muted p-3 text-sm text-muted-foreground">
          {c.blobMissing}
        </p>
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor={full ? undefined : inputId}>{c.attachment}</Label>
      {attachments.length > 0 && (
        <ol className="flex flex-col gap-1">
          {attachments.map((a, i) => (
            <li key={a.id} className="flex flex-wrap items-center gap-1 text-sm">
              <PaperclipIcon aria-hidden className="size-4 shrink-0" />
              <span className="min-w-0 flex-1 truncate">
                {c.kinds[a.kind]}: <bdi>{a.fileName}</bdi>
              </span>
              <Button type="button" variant="ghost" size="icon-sm" aria-label={interpolate(c.moveUp, { name: isolate(a.fileName) })} disabled={i === 0} onClick={() => onMove(i, -1)}>
                <ArrowUpIcon aria-hidden />
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                aria-label={interpolate(c.moveDown, { name: isolate(a.fileName) })}
                disabled={i === attachments.length - 1}
                onClick={() => onMove(i, 1)}
              >
                <ArrowDownIcon aria-hidden />
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                aria-label={interpolate(c.removeNamed, { name: isolate(a.fileName) })}
                onClick={() => onRemove(i)}
              >
                <XIcon aria-hidden />
                {c.removeAttachment}
              </Button>
            </li>
          ))}
        </ol>
      )}
      {full ? (
        <p role="note" className="text-xs text-muted-foreground">
          {interpolate(c.attachmentsFull, { max })}
        </p>
      ) : (
        <>
          <Input id={inputId} type="file" onChange={onPick} disabled={progress !== null} aria-describedby={`${inputId}-hint`} />
          <p id={`${inputId}-hint`} className="text-xs text-muted-foreground">
            {interpolate(c.attachmentsOrder, { max })} {c.attachmentHint}
          </p>
          {progress !== null && (
            <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
              <Loader2Icon aria-hidden className="size-4 animate-spin" />
              {interpolate(c.uploading, { percent: formatNumber(progress, locale) })}
            </p>
          )}
        </>
      )}
    </div>
  );
}
