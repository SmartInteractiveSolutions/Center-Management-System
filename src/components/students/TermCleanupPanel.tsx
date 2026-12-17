"use client";

import { useActionState, useId, useState, useTransition, type ReactNode } from "react";
import Link from "next/link";
import { CalendarSyncIcon, DownloadIcon, TriangleAlertIcon, Undo2Icon } from "lucide-react";
import { startTermCleanupAction, undoTermCleanupAction } from "@/app/[lang]/(admin)/admin/new-term/actions";
import { FieldError, fieldErrorId } from "@/components/forms/FieldError";
import { SubmitButton } from "@/components/forms/SubmitButton";
import { useResultToast } from "@/components/forms/useResultToast";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { localizePath } from "@/i18n/config";
import { fill } from "@/i18n/fill";
import { formatDate, formatNumber } from "@/i18n/format";
import { useI18n } from "@/i18n/I18nProvider";
import { interpolate } from "@/i18n/interpolate";
import { localName } from "@/i18n/local-name";
import type { ActionResult } from "@/lib/action-result";
import { formatMoneyPiasters } from "@/lib/money";
import type { TermCleanupCounts, TermCleanupRow } from "@/server/students/term-cleanup";

/** The plain counts; what is owed is shown after them. */
const COUNT_KEYS = [
  "students",
  "parents",
  "enrollments",
  "cards",
  "studentLogins",
  "parentLogins",
] as const;

export type TermCleanupBranch = {
  id: string;
  name: string;
  nameEn: string | null;
  /** What starting now would hide. */
  counts: TermCleanupCounts;
  pending: TermCleanupRow | null;
  history: TermCleanupRow[];
};

/**
 * «ترم جديد» (spec §10): for one branch, the Excel export first, the counts, then the
 * destructive start (the branch's name typed back); while a clean-up is pending, its
 * countdown and «تراجع», with the clashing phones when undo is refused. `branch` is null
 * with "All branches" chosen: the page then only asks for a branch.
 */
export function TermCleanupPanel({ branch }: { branch: TermCleanupBranch | null }) {
  const { t, locale } = useI18n();
  const s = t.newTerm;
  return (
    <section aria-labelledby="new-term-heading" className="flex flex-col gap-5">
      <div>
        <h1 id="new-term-heading" className="flex items-center gap-2 text-2xl font-black">
          <CalendarSyncIcon aria-hidden className="size-6" />
          {s.title}
        </h1>
        <p className="mt-1 text-sm text-muted-foreground">{s.intro}</p>
        {branch && (
          <p className="mt-1 text-sm font-medium">{fill(s.branchValue, { branch: <bdi>{localName(branch, locale)}</bdi> })}</p>
        )}
      </div>

      {!branch ? (
        <p className="rounded-xl bg-muted p-4 text-sm text-muted-foreground">{s.chooseBranch}</p>
      ) : (
        <>
          {branch.pending ? (
            <PendingCleanup cleanup={branch.pending} />
          ) : (
            <StartCleanup branch={branch} />
          )}
          <CleanupHistory history={branch.history} />
        </>
      )}
    </section>
  );
}

/** The counts; what was owed is left out when a clean-up never counted it. */
function CountsList({ counts, label }: { counts: TermCleanupCounts; label: string }) {
  const { t, locale } = useI18n();
  const line = (key: keyof TermCleanupCounts, value: ReactNode) => (
    <li key={key} className="flex justify-between gap-4 rounded-md bg-muted/50 px-3 py-1.5">
      <span>{t.newTerm.counts[key]}</span>
      <span className="font-bold tabular-nums">{value}</span>
    </li>
  );
  return (
    <ul aria-label={label} className="grid gap-1 text-sm">
      {COUNT_KEYS.map((k) => line(k, formatNumber(counts[k], locale)))}
      {counts.owing !== null && line("owing", formatNumber(counts.owing, locale))}
      {counts.owingTotal !== null &&
        line("owingTotal", <bdi>{formatMoneyPiasters(counts.owingTotal, locale)}</bdi>)}
    </ul>
  );
}

function StartCleanup({ branch }: { branch: TermCleanupBranch }) {
  const { t, locale } = useI18n();
  const s = t.newTerm;
  const uid = useId();
  const [typed, setTyped] = useState("");
  const [state, formAction] = useActionState<ActionResult<unknown> | null, FormData>(startTermCleanupAction, null);
  useResultToast(state, s.started);

  // The server accepts the branch's Arabic or English name, trimmed.
  const typedName = typed.trim();
  const matches =
    typedName !== "" && (typedName === branch.name.trim() || typedName === (branch.nameEn?.trim() ?? ""));
  const hasError = !!state && !state.ok && !!state.fieldErrors?.confirmName;
  const shownName = localName(branch, locale);

  return (
    <>
      <section aria-labelledby={`${uid}-export`} className="grid gap-3 rounded-xl bg-card p-4 ring-1 ring-foreground/10">
        <h2 id={`${uid}-export`} className="text-lg font-bold">
          {s.exportTitle}
        </h2>
        <p className="text-sm text-muted-foreground">{s.exportBody}</p>
        <div>
          <Button asChild>
            <a href={`/api/students/export?center=${encodeURIComponent(branch.id)}`} download>
              <DownloadIcon aria-hidden />
              {s.exportFirst}
            </a>
          </Button>
        </div>
      </section>

      <section aria-labelledby={`${uid}-counts`} className="grid gap-3 rounded-xl bg-card p-4 ring-1 ring-foreground/10">
        <h2 id={`${uid}-counts`} className="text-lg font-bold">
          {s.countsTitle}
        </h2>
        <CountsList counts={branch.counts} label={s.countsTitle} />
      </section>

      <section
        aria-labelledby={`${uid}-danger`}
        className="grid gap-3 rounded-xl border-2 border-destructive bg-destructive/5 p-4"
      >
        <h2 id={`${uid}-danger`} className="flex items-center gap-2 text-lg font-bold text-destructive">
          <TriangleAlertIcon aria-hidden className="size-5" />
          {s.dangerTitle}
        </h2>
        <p className="text-sm font-medium text-destructive">{s.dangerBody}</p>
        <form action={formAction} className="grid gap-3">
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={`${uid}-confirm`}>{fill(s.confirmLabel, { name: <bdi>{shownName}</bdi> })}</Label>
            <Input
              id={`${uid}-confirm`}
              name="confirmName"
              value={typed}
              onChange={(e) => setTyped(e.target.value)}
              autoComplete="off"
              aria-invalid={hasError || undefined}
              aria-describedby={hasError ? fieldErrorId("confirmName") : undefined}
            />
            <FieldError result={state} name="confirmName" />
          </div>
          <div>
            <SubmitButton
              disabled={!matches}
              className="h-9 bg-destructive px-3 text-white hover:bg-destructive/90 focus-visible:ring-destructive/40"
            >
              <TriangleAlertIcon aria-hidden />
              {s.start}
            </SubmitButton>
          </div>
        </form>
      </section>
    </>
  );
}

/** The phones of a refused undo (`cleanupClashes`), or none. */
function clashPhones(result: ActionResult | null): string[] {
  if (!result || result.ok || result.error.code !== "cleanupClashes") return [];
  const p = result.error.params?.phones;
  return typeof p === "object" && p !== null && "list" in p ? p.list : [];
}

function PendingCleanup({ cleanup }: { cleanup: TermCleanupRow }) {
  const { t, locale } = useI18n();
  const s = t.newTerm;
  const uid = useId();
  const [result, setResult] = useState<ActionResult | null>(null);
  const [pending, start] = useTransition();
  useResultToast(result, s.undone);
  const phones = clashPhones(result);
  const started = formatDate(cleanup.createdAt, locale);
  const num = (v: number) => formatNumber(v, locale);

  return (
    <section
      aria-labelledby={`${uid}-pending`}
      className="grid gap-3 rounded-xl border-2 border-destructive bg-destructive/5 p-4"
    >
      <h2 id={`${uid}-pending`} className="text-lg font-bold text-destructive">
        {s.pendingTitle}
      </h2>
      <div className="grid gap-1 text-sm">
        <p>
          {cleanup.createdByName
            ? fill(s.startedBy, { date: started, name: <bdi>{cleanup.createdByName}</bdi> })
            : interpolate(s.startedOn, { date: started })}
        </p>
        <p className="font-bold">{interpolate(s.daysLeft, { count: num(cleanup.daysLeft) })}</p>
        <p className="text-muted-foreground">{interpolate(s.erasedOn, { date: formatDate(cleanup.purgeAfter, locale) })}</p>
      </div>
      <CountsList counts={cleanup.counts} label={s.pendingTitle} />
      <div>
        <Button
          variant="outline"
          disabled={pending}
          aria-busy={pending}
          onClick={() => start(async () => setResult(await undoTermCleanupAction(cleanup.id)))}
        >
          <Undo2Icon aria-hidden />
          {s.undo}
        </Button>
      </div>
      {phones.length > 0 && (
        <div role="alert" className="grid gap-2 rounded-lg bg-background p-3 ring-1 ring-destructive/40">
          <p className="font-bold text-destructive">{s.clashesTitle}</p>
          <p className="text-sm">{s.clashesBody}</p>
          <ul className="grid gap-1 text-sm">
            {phones.map((phone) => (
              <li key={phone} className="flex flex-wrap items-center justify-between gap-2">
                <span>{fill(s.clashPhone, { phone: <bdi>{phone}</bdi> })}</span>
                <Link
                  href={`${localizePath(locale, "/admin/parents")}?q=${encodeURIComponent(phone)}`}
                  className="font-medium underline underline-offset-4"
                >
                  {s.findParent}
                </Link>
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}

function CleanupHistory({ history }: { history: TermCleanupRow[] }) {
  const { t, locale } = useI18n();
  const s = t.newTerm;
  if (history.length === 0) return null;
  const num = (v: number) => formatNumber(v, locale);
  // Erased only once the purge job really ran; past the window but not yet erased is "waiting", with no undo.
  const historyStatus = (c: TermCleanupRow): string => {
    if (c.status === "undone" && c.undoneAt) return interpolate(s.statusUndone, { date: formatDate(c.undoneAt, locale) });
    if (c.status === "erased" && c.erasedAt) return interpolate(s.statusErased, { date: formatDate(c.erasedAt, locale) });
    return interpolate(s.statusWaiting, { date: formatDate(c.purgeAfter, locale) });
  };
  return (
    <section aria-labelledby="new-term-history" className="grid gap-3">
      <h2 id="new-term-history" className="text-lg font-bold">
        {s.historyTitle}
      </h2>
      <ul className="grid gap-2">
        {history.map((c) => (
          <li key={c.id} className="grid gap-1 rounded-xl bg-card p-3 text-sm ring-1 ring-foreground/10">
            <p className="font-medium">
              {c.createdByName
                ? fill(s.startedBy, { date: formatDate(c.createdAt, locale), name: <bdi>{c.createdByName}</bdi> })
                : interpolate(s.startedOn, { date: formatDate(c.createdAt, locale) })}
            </p>
            <p className={c.status === "waiting" ? "font-medium text-destructive" : "text-muted-foreground"}>
              {historyStatus(c)}
            </p>
            <p className="text-muted-foreground">
              {interpolate(s.hidden, {
                students: num(c.counts.students),
                parents: num(c.counts.parents),
                cards: num(c.counts.cards),
              })}
            </p>
          </li>
        ))}
      </ul>
    </section>
  );
}
