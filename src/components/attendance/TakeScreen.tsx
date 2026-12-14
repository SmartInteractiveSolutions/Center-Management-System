"use client";

import { CheckIcon, ClockIcon, InfoIcon, TriangleAlertIcon, UserPlusIcon, Volume2Icon, VolumeXIcon } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { toast } from "sonner";
import {
  addGuestAction,
  closeSessionAction,
  registerAction,
  reopenSessionAction,
  scanAction,
  setMarkAction,
} from "@/app/[lang]/(admin)/admin/attendance/actions";
import { ConfirmDialog } from "@/components/forms/ConfirmDialog";
import { ScanField } from "@/components/scan/ScanField";
import { Button } from "@/components/ui/button";
import type { AttendanceStatus } from "@/db/schema";
import type { Locale } from "@/i18n/config";
import { fill } from "@/i18n/fill";
import { formatDate, formatNumber, formatTime } from "@/i18n/format";
import { formatError } from "@/i18n/format-error";
import { useI18n } from "@/i18n/I18nProvider";
import { interpolate } from "@/i18n/interpolate";
import { localName } from "@/i18n/local-name";
import { playTone, unlockOnGesture, type ToneKind } from "@/lib/attendance/sounds";
import type { ErrorPayload } from "@/lib/errors";
import type { Register, RegisterCounts, RegisterRow } from "@/server/attendance/board";
import type { ScanResult } from "@/server/attendance/marks";
import { createScanQueue } from "./scan-queue";

// The take screen (spec 2026-12-14-attendance-design §5.3, §5.5, §5.7): the session's header
// and counts, the scan field feeding a queue (one server action per scan, strictly in order),
// the result banner with its tone, and the live register with each row's buttons. While the
// session is open the register is refreshed every few seconds from the server, so another
// desk's scans show up; a refresh that started before a local change is dropped.

export type TakeRights = { add: boolean; edit: boolean };

/** A scan's (or a guest's) answer, or the action's failure. */
export type Outcome = ScanResult | { kind: "failed"; error: ErrorPayload };

/** What the banner shows: the outcome and the Cairo time (`HH:MM`) it came back. */
export type Banner = { outcome: Outcome; at: string };

/** Where the mute choice is kept on this device. */
export const MUTED_KEY = "saqr.attendance.muted";
/** How often the open register is refreshed while the tab is visible. */
export const POLL_MS = 5_000;

const MUTED_EVENT = "saqr-attendance-muted";
const STATUSES: readonly AttendanceStatus[] = ["present", "late", "excused", "absent"];

const CLOCK = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Africa/Cairo",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

/** `HH:MM` of `d` on the Cairo clock. */
export function cairoClock(d: Date): string {
  return CLOCK.format(d);
}

/** The tone for an outcome: rising for a mark, double for "already" and guests, a buzz for refusals. */
export function toneFor(o: Outcome): ToneKind {
  switch (o.kind) {
    case "marked":
      return o.guest ? "notice" : "ok";
    case "already":
    case "notInGroup":
      return "notice";
    default:
      return "error";
  }
}

/** The register's counts from its rows, as the server counts them (guests apart). */
export function countRows(rows: RegisterRow[]): RegisterCounts {
  const c: RegisterCounts = { present: 0, late: 0, absent: 0, excused: 0, notYet: 0, roster: 0, guests: 0 };
  for (const r of rows) {
    if (r.guest) {
      c.guests++;
      continue;
    }
    c.roster++;
    if (r.status === null) c.notYet++;
    else c[r.status]++;
  }
  return c;
}

const byName = (a: RegisterRow, b: RegisterRow) => a.name.localeCompare(b.name, "ar") || a.code.localeCompare(b.code);

/** The register with `row` written in (replacing that student's row, or added in name order). */
export function withRow(reg: Register, row: RegisterRow): Register {
  const rows = reg.rows.some((r) => r.studentId === row.studentId)
    ? reg.rows.map((r) => (r.studentId === row.studentId ? row : r))
    : [...reg.rows, row].sort(byName);
  return { ...reg, rows, counts: countRows(rows) };
}

/** Roles whose own keys (typeahead, Space to pick) belong to them, and the containers of such items. */
const KEEPS_KEYS = new Set(["menuitem", "menuitemcheckbox", "menuitemradio", "option", "menu", "menubar", "listbox"]);
const FIELD_TAGS = new Set(["INPUT", "TEXTAREA", "SELECT"]);

type FocusedLike = Pick<Element, "tagName" | "getAttribute"> & {
  isContentEditable?: boolean;
  parentElement: FocusedLike | null;
};

/**
 * Whether a keydown on the take screen should move focus to the scan field (so a desk scan
 * typed while a button has focus lands in the field). Only single characters other than Space,
 * with no Ctrl, Cmd or Alt: Space presses the focused button, and Enter and other named keys
 * keep their meaning. Never while a dialog is open, in a field, on a menu item or option, inside
 * an open menu or listbox, or on the trigger of an open menu (its typeahead).
 */
export function sendsKeyToScan(
  e: Pick<KeyboardEvent, "key" | "ctrlKey" | "metaKey" | "altKey">,
  focused: Element | null,
  dialogOpen: boolean,
): boolean {
  if (e.key.length !== 1 || e.key === " " || e.ctrlKey || e.metaKey || e.altKey) return false;
  if (dialogOpen) return false;
  const el = focused as FocusedLike | null;
  if (!el) return true;
  if (FIELD_TAGS.has(el.tagName.toUpperCase()) || el.isContentEditable) return false;
  if (el.getAttribute("aria-expanded") === "true" && (el.getAttribute("aria-haspopup") ?? "false") !== "false") {
    return false;
  }
  for (let node: FocusedLike | null = el; node; node = node.parentElement) {
    const role = node.getAttribute("role");
    if (role && KEEPS_KEYS.has(role)) return false;
  }
  return true;
}

type VisibilityTarget = EventTarget & { readonly visibilityState: DocumentVisibilityState };

/**
 * Calls `refresh` now and every `ms` while `doc` is visible, and at once when it becomes visible
 * again. Refreshing on start matters with Cache Components: a take screen that <Activity> shows
 * again re-runs its effects, and should not wait `ms` for the other desks' scans. Returns the
 * function that stops polling.
 */
export function pollWhileVisible(refresh: () => void, doc: VisibilityTarget, ms: number = POLL_MS): () => void {
  const tick = () => {
    if (doc.visibilityState === "visible") refresh();
  };
  tick();
  const timer = setInterval(tick, ms);
  doc.addEventListener("visibilitychange", tick);
  return () => {
    clearInterval(timer);
    doc.removeEventListener("visibilitychange", tick);
  };
}

function readMuted(): boolean {
  try {
    return window.localStorage.getItem(MUTED_KEY) === "1";
  } catch {
    return false;
  }
}

function subscribeMuted(onChange: () => void): () => void {
  window.addEventListener("storage", onChange);
  window.addEventListener(MUTED_EVENT, onChange);
  return () => {
    window.removeEventListener("storage", onChange);
    window.removeEventListener(MUTED_EVENT, onChange);
  };
}

function writeMuted(muted: boolean): void {
  try {
    window.localStorage.setItem(MUTED_KEY, muted ? "1" : "0");
  } catch {
    // Private mode or storage full: the choice lasts until the page is left.
  }
  window.dispatchEvent(new Event(MUTED_EVENT));
}

/** Plays `kind` unless this device muted the take screen (read at play time, never stale). */
function sound(kind: ToneKind): void {
  if (!readMuted()) playTone(kind);
}

/** The session's date (`YYYY-MM-DD`) as a Date that is that day in Cairo. */
const dayOf = (date: string) => new Date(`${date}T12:00:00Z`);

type Tone = "present" | "late" | "already" | "notInGroup" | "refused";

const TONE_CLASS: Record<Tone, string> = {
  present: "border-emerald-600/40 bg-emerald-500/15 text-emerald-950 dark:text-emerald-100",
  late: "border-amber-600/40 bg-amber-400/20 text-amber-950 dark:text-amber-100",
  already: "border-sky-600/40 bg-sky-500/15 text-sky-950 dark:text-sky-100",
  notInGroup: "border-yellow-600/50 bg-yellow-300/30 text-yellow-950 dark:text-yellow-100",
  refused: "border-destructive/40 bg-destructive/10 text-destructive",
};

const TONE_ICON: Record<Tone, ReactNode> = {
  present: <CheckIcon aria-hidden className="mt-1 size-5 shrink-0" />,
  late: <ClockIcon aria-hidden className="mt-1 size-5 shrink-0" />,
  already: <InfoIcon aria-hidden className="mt-1 size-5 shrink-0" />,
  notInGroup: <UserPlusIcon aria-hidden className="mt-1 size-5 shrink-0" />,
  refused: <TriangleAlertIcon aria-hidden className="mt-1 size-5 shrink-0" />,
};

/**
 * The last scan's answer: green present, amber late, blue already marked, yellow not in this
 * group (with «ضيفه كضيف», which adds the student as a guest and reports that outcome), red
 * refused with the reason (a lost card shows the card that replaced it).
 */
export function ScanBanner({
  sessionId,
  banner,
  onOutcome,
}: {
  sessionId: string;
  banner: Banner;
  onOutcome: (o: Outcome) => void;
}) {
  const { t, locale } = useI18n();
  const a = t.attendance;
  const [adding, setAdding] = useState(false);
  const o = banner.outcome;
  const at = <bdi dir="ltr">{formatTime(banner.at, locale)}</bdi>;

  const addGuest = async (studentId: string) => {
    setAdding(true);
    try {
      const res = await addGuestAction(sessionId, studentId);
      onOutcome(res.ok ? res.data : { kind: "failed", error: res.error });
    } catch {
      onOutcome({ kind: "failed", error: { code: "unknown" } });
    } finally {
      setAdding(false);
    }
  };

  let tone: Tone;
  let body: ReactNode;
  switch (o.kind) {
    case "marked": {
      const late = o.status === "late";
      tone = late ? "late" : "present";
      const text = o.guest ? (late ? a.banner.guestLate : a.banner.guest) : late ? a.banner.late : a.banner.present;
      body = <p className="font-bold">{fill(text, { name: <bdi>{o.student.name}</bdi>, time: at })}</p>;
      break;
    }
    case "already":
      tone = "already";
      body = (
        <p className="font-bold">
          {fill(a.banner.already, {
            name: <bdi>{o.student.name}</bdi>,
            status: a.status[o.status],
            time: <bdi dir="ltr">{formatTime(cairoClock(new Date(o.markedAt)), locale)}</bdi>,
          })}
        </p>
      );
      break;
    case "notInGroup":
      tone = "notInGroup";
      body = (
        <>
          <p className="font-bold">{fill(a.banner.notInGroup, { name: <bdi>{o.student.name}</bdi> })}</p>
          <Button
            type="button"
            size="sm"
            className="w-fit"
            disabled={adding}
            onClick={() => void addGuest(o.student.id)}
          >
            {a.addGuest}
          </Button>
        </>
      );
      break;
    case "refused":
      tone = "refused";
      body = (
        <>
          <p className="font-bold">{a.refused[o.reason]}</p>
          {o.studentName && <p>{fill(a.banner.owner, { name: <bdi>{o.studentName}</bdi> })}</p>}
          {o.currentCode && <p>{fill(a.banner.currentCode, { code: <bdi>{o.currentCode}</bdi> })}</p>}
        </>
      );
      break;
    case "closed":
      tone = "refused";
      body = <p className="font-bold">{a.banner.closed}</p>;
      break;
    case "failed":
      tone = "refused";
      body = <p className="font-bold">{formatError(t.errors, locale, o.error)}</p>;
      break;
  }

  return (
    <div data-tone={tone} className={`flex gap-3 rounded-xl border px-4 py-3 text-lg ${TONE_CLASS[tone]}`}>
      {TONE_ICON[tone]}
      <div className="flex min-w-0 flex-col gap-1.5">{body}</div>
    </div>
  );
}

const STATUS_CLASS: Record<AttendanceStatus, string> = {
  present: "text-emerald-700 dark:text-emerald-300",
  late: "text-amber-700 dark:text-amber-300",
  excused: "text-sky-700 dark:text-sky-300",
  absent: "text-destructive",
};

/** One list of the register, each row with its status, time and (when allowed) the four buttons. */
function RegisterList({
  title,
  rows,
  canMark,
  marking,
  onMark,
  locale,
}: {
  title: string;
  rows: RegisterRow[];
  canMark: boolean;
  marking: string | null;
  onMark: (row: RegisterRow, status: AttendanceStatus) => void;
  locale: Locale;
}) {
  const { t } = useI18n();
  const a = t.attendance;
  return (
    <section className="flex flex-col gap-2 rounded-xl bg-card p-4 ring-1 ring-foreground/10">
      <h2 className="font-bold">
        {title} <span className="text-muted-foreground tabular-nums">({formatNumber(rows.length, locale)})</span>
      </h2>
      {rows.length === 0 ? (
        <p className="text-sm text-muted-foreground">{a.emptyList}</p>
      ) : (
        <ul className="flex flex-col divide-y divide-foreground/10">
          {rows.map((r) => (
            <li key={r.studentId} className="flex flex-wrap items-center gap-x-3 gap-y-2 py-2">
              <span className="me-auto flex min-w-0 flex-col">
                <bdi className="font-medium">{r.name}</bdi>
                <span className="text-xs text-muted-foreground">
                  <bdi>{r.code}</bdi>
                  {r.status && (
                    <>
                      {" · "}
                      <span className={`font-semibold ${STATUS_CLASS[r.status]}`}>{a.status[r.status]}</span>
                      {r.markedAt && (
                        <>
                          {" · "}
                          <bdi dir="ltr">{formatTime(cairoClock(new Date(r.markedAt)), locale)}</bdi>
                        </>
                      )}
                    </>
                  )}
                </span>
              </span>
              {canMark && (
                <div role="group" aria-label={r.name} className="flex flex-wrap gap-1">
                  {STATUSES.map((s) => (
                    <Button
                      key={s}
                      type="button"
                      size="sm"
                      variant={r.status === s ? "default" : "outline"}
                      aria-pressed={r.status === s}
                      disabled={marking === r.studentId}
                      onClick={() => onMark(r, s)}
                    >
                      {a.status[s]}
                    </Button>
                  ))}
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function Count({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-lg bg-muted/50 p-3">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="text-xl font-bold tabular-nums">
        <bdi dir="ltr">{value}</bdi>
      </dd>
    </div>
  );
}

/**
 * The take screen for one session. `today` is Cairo today (from the server); `rights` are the
 * viewer's attendance rights in a one-branch scope (both false in "All branches", where
 * `chooseBranch` asks to pick the branch).
 */
export function TakeScreen({
  register: initial,
  today,
  rights,
  chooseBranch,
}: {
  register: Register;
  today: string;
  rights: TakeRights;
  chooseBranch: boolean;
}) {
  const { t, locale } = useI18n();
  const a = t.attendance;
  const [register, setRegister] = useState(initial);
  const [banner, setBanner] = useState<Banner | null>(null);
  const [scanning, setScanning] = useState(0);
  const [busy, setBusy] = useState(false);
  const [marking, setMarking] = useState<string | null>(null);
  const muted = useSyncExternalStore(subscribeMuted, readMuted, () => false);
  // Bumped by every local change: a refresh that started before one would undo it, so it is dropped.
  const version = useRef(0);
  // Refreshes in order of asking: only the newest may land.
  const latest = useRef(0);

  const sessionId = initial.session.id;
  const { closed, date, closedAutomatically } = register.session;
  const live = !closed && date === today;
  const canScan = live && rights.add;
  const canMark = (live && rights.add) || (closed && rights.edit);
  const canClose = !closed && rights.add;
  const canReopen = closed && rights.edit && date === today;

  const refresh = useCallback(async () => {
    const v = version.current;
    const n = ++latest.current;
    try {
      const res = await registerAction(sessionId);
      if (res.ok && n === latest.current && v === version.current) setRegister(res.data);
    } catch {
      // Offline for a moment: the next refresh tries again.
    }
  }, [sessionId]);

  const change = useCallback((f: (r: Register) => Register) => {
    version.current++;
    setRegister(f);
  }, []);

  const handle = useCallback(
    (o: Outcome) => {
      const now = new Date();
      setBanner({ outcome: o, at: cairoClock(now) });
      sound(toneFor(o));
      if (o.kind === "marked") {
        const { id, name, code } = o.student;
        change((r) =>
          withRow(r, {
            studentId: id,
            name,
            code,
            status: o.status,
            method: "scan",
            guest: o.guest,
            markedAt: now.toISOString(),
          }),
        );
      } else if (o.kind === "already") {
        change((r) => {
          const row = r.rows.find((x) => x.studentId === o.student.id);
          return row ? withRow(r, { ...row, status: o.status, markedAt: o.markedAt }) : r;
        });
      } else if (o.kind === "closed") {
        void refresh();
      }
    },
    [change, refresh],
  );

  // One line for every scan, made on the first one: `handle` never changes for this session.
  const queue = useRef<ReturnType<typeof createScanQueue> | null>(null);
  const onCode = (raw: string) => {
    queue.current ??= createScanQueue(async (code) => {
      setScanning((n) => n + 1);
      try {
        const res = await scanAction(sessionId, code);
        handle(res.ok ? res.data : { kind: "failed", error: res.error });
      } catch {
        handle({ kind: "failed", error: { code: "unknown" } });
      } finally {
        setScanning((n) => n - 1);
      }
    });
    queue.current.push(raw);
  };

  // The desk scanner types into whatever has focus. After a click (a row's button, the mute
  // toggle) the next card's keys are sent back to the scan field, so its Enter never presses
  // the button (see `sendsKeyToScan` for when they are not).
  const scanBox = useRef<HTMLDivElement>(null);
  const refocus = () => scanBox.current?.querySelector("input")?.focus();
  useEffect(() => {
    if (!canScan) return;
    const onKey = (e: KeyboardEvent) => {
      const dialogOpen = document.querySelector('[role="dialog"], [role="alertdialog"]') !== null;
      if (!sendsKeyToScan(e, document.activeElement, dialogOpen)) return;
      scanBox.current?.querySelector("input")?.focus();
    };
    document.addEventListener("keydown", onKey, true);
    return () => document.removeEventListener("keydown", onKey, true);
  }, [canScan]);

  // Safari starts Web Audio only inside a gesture: unlock it on the screen's first key or
  // click, not when the scan's answer comes back.
  useEffect(() => unlockOnGesture(document), []);

  useEffect(() => {
    if (closed) return;
    return pollWhileVisible(() => void refresh(), document);
  }, [closed, refresh]);

  // Next keeps this page mounted (hidden by <Activity>) after the desk leaves it. A banner from
  // then would read as a fresh scan on coming back: clear it when the screen is hidden.
  useLayoutEffect(() => () => setBanner(null), []);

  const fail = (error: ErrorPayload) => {
    toast.error(formatError(t.errors, locale, error));
    sound("error");
  };

  const mark = async (row: RegisterRow, status: AttendanceStatus) => {
    setMarking(row.studentId);
    try {
      const res = await setMarkAction(sessionId, row.studentId, status);
      if (!res.ok) {
        fail(res.error);
        void refresh();
        return;
      }
      change((r) => {
        const current = r.rows.find((x) => x.studentId === row.studentId) ?? row;
        return withRow(r, { ...current, status, method: "manual", markedAt: new Date().toISOString() });
      });
    } catch {
      fail({ code: "unknown" });
    } finally {
      setMarking(null);
      refocus();
    }
  };

  const closeNow = async () => {
    setBusy(true);
    try {
      const res = await closeSessionAction(sessionId);
      if (!res.ok) return fail(res.error);
      toast.success(interpolate(a.closedToast, { count: formatNumber(res.data.markedAbsent, locale) }));
      setBanner(null);
      version.current++;
      await refresh();
    } catch {
      fail({ code: "unknown" });
    } finally {
      setBusy(false);
    }
  };

  const reopenNow = async () => {
    setBusy(true);
    try {
      const res = await reopenSessionAction(sessionId);
      if (!res.ok) return fail(res.error);
      toast.success(a.reopened);
      version.current++;
      await refresh();
    } catch {
      fail({ code: "unknown" });
    } finally {
      setBusy(false);
    }
  };

  const { group, counts, rows } = register;
  const n = (x: number) => formatNumber(x, locale);
  const roster = rows.filter((r) => !r.guest);
  const presentRows = roster.filter((r) => r.status === "present" || r.status === "late");
  const notYetRows = roster.filter((r) => r.status === null);
  const awayRows = roster.filter((r) => r.status === "absent" || r.status === "excused");
  const guestRows = rows.filter((r) => r.guest);
  const list = (title: string, items: RegisterRow[]) => (
    <RegisterList title={title} rows={items} canMark={canMark} marking={marking} onMark={(r, s) => void mark(r, s)} locale={locale} />
  );

  return (
    <div className="flex flex-col gap-5">
      <header className="flex flex-wrap items-start gap-3">
        <div className="me-auto flex min-w-0 flex-col gap-1">
          <h1 className="text-2xl font-black">
            <bdi>{localName(group.level, locale)}</bdi>
            {" – "}
            <bdi>{localName(group.subject, locale)}</bdi>
          </h1>
          <p className="text-sm text-muted-foreground">
            <bdi>{localName(group.teacher, locale)}</bdi>
            {" · "}
            <bdi dir="ltr">
              {formatTime(group.startTime, locale)} – {formatTime(group.endTime, locale)}
            </bdi>
            {" · "}
            {a.room} <bdi>{group.roomName}</bdi>
            {" · "}
            {formatDate(dayOf(date), locale)}
          </p>
        </div>
        <Button
          type="button"
          variant="outline"
          size="icon"
          aria-label={a.mute}
          title={muted ? a.unmute : a.mute}
          aria-pressed={muted}
          onClick={() => writeMuted(!muted)}
        >
          {muted ? <VolumeXIcon aria-hidden /> : <Volume2Icon aria-hidden />}
        </Button>
      </header>

      <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <Count label={a.counts.present} value={`${n(counts.present + counts.late)}/${n(counts.roster)}`} />
        <Count label={a.counts.late} value={n(counts.late)} />
        {closed ? (
          <Count label={a.counts.absent} value={n(counts.absent)} />
        ) : (
          <Count label={a.counts.notYet} value={n(counts.notYet)} />
        )}
        <Count label={a.counts.guests} value={n(counts.guests)} />
      </dl>

      {chooseBranch && <p className="rounded-xl bg-muted p-4 text-sm text-muted-foreground">{a.chooseBranchSession}</p>}
      {closed && (
        <p role="status" className="rounded-xl bg-muted p-4 text-sm font-medium">
          {a.closedNote}
          {closedAutomatically && (
            <>
              {" · "}
              <span className="font-bold">{a.closedAuto}</span>
            </>
          )}
        </p>
      )}
      {!closed && date !== today && (
        <p role="status" className="rounded-xl bg-muted p-4 text-sm font-medium">
          {a.staleOpen}
        </p>
      )}

      {canScan && (
        <section className="flex flex-col gap-3 rounded-xl bg-card p-4 ring-1 ring-foreground/10">
          <div ref={scanBox}>
            <ScanField
              onCode={onCode}
              label={a.scanLabel}
              hint={a.scanHint}
              autoFocus
              pending={scanning > 0}
              dir="ltr"
            />
          </div>
          <div role="status" aria-live="polite">
            {banner && (
              <ScanBanner
                sessionId={sessionId}
                banner={banner}
                onOutcome={(o) => {
                  handle(o);
                  refocus();
                }}
              />
            )}
          </div>
        </section>
      )}

      {(canClose || canReopen) && (
        <div className="flex flex-wrap items-center gap-2">
          {canClose && (
            <ConfirmDialog
              title={a.closeTitle}
              body={interpolate(a.closeBody, { count: n(counts.notYet) })}
              confirmLabel={a.close}
              destructive
              onConfirm={() => void closeNow()}
            >
              <Button type="button" variant="outline" disabled={busy}>
                {a.close}
              </Button>
            </ConfirmDialog>
          )}
          {canReopen && (
            <Button type="button" variant="outline" disabled={busy} onClick={() => void reopenNow()}>
              {a.reopen}
            </Button>
          )}
          {!closed && <span className="text-xs text-muted-foreground">{a.autoRefresh}</span>}
        </div>
      )}

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        {list(a.presentList, presentRows)}
        {!closed && list(a.notYet, notYetRows)}
        {(closed || awayRows.length > 0) && list(a.absentList, awayRows)}
        {list(a.guests, guestRows)}
      </div>
    </div>
  );
}
