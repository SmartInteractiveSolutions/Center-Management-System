"use client";

import { Fragment, useEffect, useId, useLayoutEffect, useReducer, useRef, useState, type ReactNode } from "react";
import {
  collectContextAction,
  collectPaymentAction,
  findStudentForCollectAction,
} from "@/app/[lang]/(admin)/admin/payments/actions";
import { searchStudentsAction } from "@/app/[lang]/(admin)/admin/search-actions";
import { ScanField } from "@/components/scan/ScanField";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { localizePath, type Locale } from "@/i18n/config";
import { fill } from "@/i18n/fill";
import { formatList } from "@/i18n/format";
import { formatError } from "@/i18n/format-error";
import { useI18n } from "@/i18n/I18nProvider";
import { interpolate } from "@/i18n/interpolate";
import { localName } from "@/i18n/local-name";
import type { ErrorPayload } from "@/lib/errors";
import { createLatest, settledAction } from "@/lib/latest-request";
import { formatMoneyPiasters, parseMoneyToPiasters } from "@/lib/money";
import { parseScannedCode } from "@/lib/student-code";
import type { Refusal } from "@/server/attendance/marks";
import type { CollectContext } from "@/server/payments/collect";
import type { ChargeRow } from "@/server/payments/ledger";
import type { StudentSearchResult } from "@/server/students/search";
import { chargeLabelText, dueDateText } from "./labels";

// «تحصيل الدفع» (spec 2026-12-14-payments-design §5.5): find the student, see what they owe,
// take money, print the receipt. The state lives in a reducer, and the confirm line comes from
// `planPayment`, which spends the money as the server does (`collectPayment`): every open fee
// oldest first, or only the ticked ones in that same order, and the rest is credit.

export type Chip = "owes" | "thisMonth" | "plus1" | "plus2";
export type CollectDone = { paymentId: string; receiptNo: number; amount: number };
/** `refreshed`: a ticked fee was closed meanwhile. `unsure`: the connection dropped while saving. */
export type CollectNotice = "refreshed" | "unsure";

export type CollectState = {
  ctx: CollectContext | null;
  amountText: string;
  /** «اختار بنفسي». */
  pick: boolean;
  ticked: string[];
  note: string;
  done: CollectDone | null;
  /** The name search's answer, to choose from. */
  results: StudentSearchResult[] | null;
  refusal: Refusal | null;
  error: ErrorPayload | null;
  notice: CollectNotice | null;
};

export type CollectAction =
  | { type: "loaded"; ctx: CollectContext }
  /** The same student read again: what was typed stays; ticks on closed fees go. */
  | { type: "refreshed"; ctx: CollectContext }
  | { type: "results"; results: StudentSearchResult[] }
  | { type: "refused"; refusal: Refusal }
  | { type: "lookupFailed"; error: ErrorPayload }
  | { type: "amount"; text: string }
  | { type: "chip"; chip: Chip }
  | { type: "pick"; on: boolean }
  | { type: "tick"; chargeId: string; on: boolean }
  | { type: "note"; text: string }
  | { type: "saveFailed"; error: ErrorPayload | null; notice: CollectNotice | null }
  | { type: "saved"; done: CollectDone; ctx: CollectContext | null }
  | { type: "reset" }
  /** The page was left: a finished receipt doesn't wait for the next visit. */
  | { type: "left"; opened: CollectContext | null };

export function initialCollectState(ctx: CollectContext | null): CollectState {
  return {
    ctx,
    amountText: "",
    pick: false,
    ticked: [],
    note: "",
    done: null,
    results: null,
    refusal: null,
    error: null,
    notice: null,
  };
}

/** The typed amount in piasters, or null when it isn't an amount above 0. */
function parseAmount(text: string): number | null {
  const p = parseMoneyToPiasters(text);
  return p !== null && p > 0 ? p : null;
}

/** Piasters as the amount field's text: `60`, `120.50`. */
function amountInput(p: number): string {
  const pounds = String(Math.floor(p / 100));
  return p % 100 === 0 ? pounds : `${pounds}.${String(p % 100).padStart(2, "0")}`;
}

function chipAmount(chip: Chip, ctx: CollectContext, text: string): number {
  switch (chip) {
    case "owes":
      return ctx.ledger.owes;
    case "thisMonth":
      return ctx.thisMonthRemaining;
    case "plus1":
    case "plus2":
      return (parseMoneyToPiasters(text) ?? 0) + (chip === "plus1" ? 1 : 2) * ctx.monthlyFees;
  }
}

const openCharges = (ctx: CollectContext) => ctx.ledger.charges.filter((c) => c.remaining > 0);

export function collectReducer(s: CollectState, a: CollectAction): CollectState {
  switch (a.type) {
    case "loaded":
      return initialCollectState(a.ctx);
    case "refreshed": {
      const open = new Set(openCharges(a.ctx).map((c) => c.id));
      return { ...s, ctx: a.ctx, ticked: s.ticked.filter((id) => open.has(id)) };
    }
    // A look-up that found nobody clears the previous student, so money is never taken for
    // them by mistake.
    case "results":
      return { ...initialCollectState(null), results: a.results };
    case "refused":
      return { ...initialCollectState(null), refusal: a.refusal };
    case "lookupFailed":
      return { ...initialCollectState(null), error: a.error };
    case "amount":
      return { ...s, amountText: a.text, error: null };
    case "chip":
      return s.ctx ? { ...s, amountText: amountInput(chipAmount(a.chip, s.ctx, s.amountText)), error: null } : s;
    case "pick":
      return { ...s, pick: a.on, ticked: [] };
    case "tick": {
      const others = s.ticked.filter((id) => id !== a.chargeId);
      return { ...s, ticked: a.on ? [...others, a.chargeId] : others };
    }
    case "note":
      return { ...s, note: a.text };
    case "saveFailed":
      return { ...s, error: a.error, notice: a.notice };
    case "saved":
      return { ...initialCollectState(a.ctx), done: a.done };
    case "reset":
      return initialCollectState(null);
    case "left":
      return s.done ? initialCollectState(a.opened) : s;
  }
}

/** What `amount` pays: the open fees oldest first (only the ticked ones when given), then credit. */
export function planPayment(
  ctx: CollectContext,
  amount: number,
  ticked: string[] | null,
): { lines: { charge: ChargeRow; amount: number }[]; toCredit: number } {
  const lines: { charge: ChargeRow; amount: number }[] = [];
  let left = amount;
  for (const charge of openCharges(ctx)) {
    if (left <= 0) break;
    if (ticked !== null && !ticked.includes(charge.id)) continue;
    const take = Math.min(left, charge.remaining);
    lines.push({ charge, amount: take });
    left -= take;
  }
  return { lines, toCredit: left };
}

/** The receipt's print address, which opens the print dialog by itself. */
export function receiptHref(locale: Locale, paymentId: string): string {
  return localizePath(locale, `/receipt/${paymentId}?print=1`);
}

function Stat({ label, value }: { label: string; value: ReactNode }) {
  return (
    <div className="rounded-lg bg-muted/50 p-3">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="text-xl font-bold tabular-nums">{value}</dd>
    </div>
  );
}

/** Open fees with what's paid and left of each; with a tick box each in «اختار بنفسي». */
function ChargesTable({
  title,
  rows,
  pick,
  ticked,
  onTick,
}: {
  title: string;
  rows: ChargeRow[];
  pick: boolean;
  ticked: string[];
  onTick: (chargeId: string, on: boolean) => void;
}) {
  const { t, locale } = useI18n();
  const c = t.payments.collect;
  const money = (p: number) => <bdi>{formatMoneyPiasters(p, locale)}</bdi>;
  return (
    <section className="flex flex-col gap-2">
      <h3 className="font-bold">{title}</h3>
      <Table>
        <TableHeader>
          <TableRow>
            {pick && <TableHead className="text-start">{c.col.pick}</TableHead>}
            <TableHead className="text-start">{c.col.what}</TableHead>
            <TableHead className="text-start">{c.col.amount}</TableHead>
            <TableHead className="text-start">{c.col.paid}</TableHead>
            <TableHead className="text-start">{c.col.remaining}</TableHead>
            <TableHead className="text-start">{c.col.due}</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map((r) => {
            const label = chargeLabelText(r.label, locale);
            return (
              <TableRow key={r.id}>
                {pick && (
                  <TableCell>
                    <input
                      type="checkbox"
                      className="size-4 accent-primary"
                      checked={ticked.includes(r.id)}
                      onChange={(e) => onTick(r.id, e.target.checked)}
                      aria-label={interpolate(c.pickFee, { label })}
                    />
                  </TableCell>
                )}
                <TableCell className="min-w-48 whitespace-normal">
                  <bdi>{label}</bdi>
                </TableCell>
                <TableCell>{money(r.amount)}</TableCell>
                <TableCell>{money(r.paid)}</TableCell>
                <TableCell className="font-bold">{money(r.remaining)}</TableCell>
                <TableCell>{dueDateText(r.dueDate, locale)}</TableCell>
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
    </section>
  );
}

/**
 * The collect screen for one branch. `initial` is the student opened by `?student=`.
 * `canSearch` (`students.view`) adds the name search to the scan field; `canPrint`
 * (`payments.view`) offers the receipt. `initialState` is for tests.
 */
export function CollectScreen({
  initial,
  canSearch,
  canPrint,
  initialState,
}: {
  initial: CollectContext | null;
  canSearch: boolean;
  canPrint: boolean;
  initialState?: CollectState;
}) {
  const { t, locale } = useI18n();
  const c = t.payments.collect;
  const uid = useId();
  // As first opened: saving revalidates the page, which sends a new `initial` for the same student.
  const [opened] = useState(initial);
  const [s, dispatch] = useReducer(collectReducer, initialState ?? initialCollectState(initial));
  const [finding, setFinding] = useState(0);
  const [saving, setSaving] = useState(false);
  // Two scans in a row: only the newer answer counts, however the replies arrive.
  const [latest] = useState(createLatest);
  // Set at once, unlike `saving`: a double click never sends the payment twice.
  const busy = useRef(false);

  const money = (p: number) => <bdi>{formatMoneyPiasters(p, locale)}</bdi>;
  const { ctx, done } = s;
  const amount = parseAmount(s.amountText);
  const badAmount = s.amountText.trim() !== "" && amount === null;

  const find = async (look: () => Promise<CollectAction>) => {
    if (busy.current) return;
    setFinding((n) => n + 1);
    try {
      const { current, value } = await latest(look);
      if (current) dispatch(value);
    } finally {
      setFinding((n) => n - 1);
    }
  };

  const load = async (studentId: string): Promise<CollectAction> => {
    const res = await settledAction(() => collectContextAction(studentId));
    return res.ok ? { type: "loaded", ctx: res.data } : { type: "lookupFailed", error: res.error };
  };

  // A card is read as attendance reads it; anything else is a name or a phone to search for.
  const onCode = (raw: string) =>
    void find(async () => {
      if (canSearch && !parseScannedCode(raw)) {
        const res = await settledAction(() => searchStudentsAction(raw));
        return res.ok ? { type: "results", results: res.data.results } : { type: "lookupFailed", error: res.error };
      }
      const res = await settledAction(() => findStudentForCollectAction(raw));
      if (!res.ok) return { type: "lookupFailed", error: res.error };
      return res.data.kind === "found" ? load(res.data.studentId) : { type: "refused", refusal: res.data };
    });

  // Next keeps this page mounted (hidden by <Activity>) after it is left. A finished receipt is
  // cleared then, and on coming back the student is read again: another desk may have collected.
  useLayoutEffect(() => () => dispatch({ type: "left", opened }), [opened]);
  const studentId = ctx?.student.id ?? null;
  const shownStudent = useRef(studentId);
  useEffect(() => {
    shownStudent.current = studentId;
  }, [studentId]);
  const seen = useRef(false);
  useEffect(() => {
    const id = shownStudent.current;
    if (seen.current && id !== null) {
      void settledAction(() => collectContextAction(id)).then((res) => {
        if (res.ok && shownStudent.current === id && !busy.current) dispatch({ type: "refreshed", ctx: res.data });
      });
    }
    seen.current = true;
  }, []);

  const save = async () => {
    if (busy.current || finding > 0 || !ctx || amount === null) return;
    busy.current = true;
    setSaving(true);
    const id = ctx.student.id;
    const reread = async () => {
      const res = await settledAction(() => collectContextAction(id));
      return res.ok ? res.data : null;
    };
    try {
      const res = await collectPaymentAction({
        studentId: id,
        amount,
        chargeIds: s.pick ? s.ticked : undefined,
        note: s.note.trim() || null,
      }).catch(() => null);
      if (res?.ok) {
        dispatch({ type: "saved", done: { ...res.data, amount }, ctx: await reread() });
      } else if (res === null || res.error.code === "chargeNotOpen") {
        const fresh = await reread();
        if (fresh) dispatch({ type: "refreshed", ctx: fresh });
        // No answer: the payment may be in, so this never says "try again".
        if (res === null) dispatch({ type: "saveFailed", error: null, notice: "unsure" });
        else if (fresh) dispatch({ type: "saveFailed", error: null, notice: "refreshed" });
        else dispatch({ type: "saveFailed", error: res.error, notice: null });
      } else {
        const field = Object.values(res.fieldErrors ?? {})[0];
        dispatch({ type: "saveFailed", error: field ?? res.error, notice: null });
      }
    } finally {
      busy.current = false;
      setSaving(false);
    }
  };

  const confirmLine = () => {
    if (!ctx || amount === null) return null;
    const { lines, toCredit } = planPayment(ctx, amount, s.pick ? s.ticked : null);
    const separator = formatList(["", ""], locale);
    const items = lines.map((l, i) => (
      <Fragment key={l.charge.id}>
        {i > 0 && separator}
        {fill(l.amount < l.charge.remaining ? c.confirm.itemPart : c.confirm.item, {
          label: <bdi>{chargeLabelText(l.charge.label, locale)}</bdi>,
          amount: money(l.amount),
          remaining: money(l.charge.remaining),
        })}
      </Fragment>
    ));
    const text = lines.length === 0 ? c.confirm.creditOnly : toCredit > 0 ? c.confirm.paysAndCredit : c.confirm.pays;
    return (
      <p data-confirm="" aria-live="polite" className="rounded-lg bg-muted p-3 font-medium">
        {fill(text, { items, credit: money(toCredit) })}
      </p>
    );
  };

  const problem = (s.error || s.notice) && (
    <p role="alert" className="rounded-lg border border-destructive/40 bg-destructive/10 p-3 font-medium text-destructive">
      {s.notice ? c[s.notice] : s.error && formatError(t.errors, locale, s.error)}
    </p>
  );

  const chips: { chip: Chip; value: number }[] = ctx
    ? [
        { chip: "owes", value: ctx.ledger.owes },
        { chip: "thisMonth", value: ctx.thisMonthRemaining },
        { chip: "plus1", value: ctx.monthlyFees },
        { chip: "plus2", value: ctx.monthlyFees },
      ]
    : [];
  const open = ctx ? openCharges(ctx) : [];
  const due = open.filter((r) => r.due);
  const notDue = open.filter((r) => !r.due);
  const tick = (chargeId: string, on: boolean) => dispatch({ type: "tick", chargeId, on });

  return (
    <div className="flex flex-col gap-5">
      {/* A new key after «طالب جديد» mounts a fresh, focused field for the next card. */}
      <section
        key={ctx || done ? "busy" : "free"}
        className="flex flex-col gap-3 rounded-xl bg-card p-4 ring-1 ring-foreground/10"
      >
        <ScanField
          onCode={onCode}
          label={canSearch ? c.findLabel : c.scanLabel}
          hint={canSearch ? c.findHint : c.scanHint}
          autoFocus={!ctx && !done}
          pending={finding > 0}
        />
        {s.refusal && (
          <div
            role="alert"
            className="flex flex-col gap-1 rounded-lg border border-destructive/40 bg-destructive/10 p-3 text-destructive"
          >
            <p className="font-bold">{t.attendance.refused[s.refusal.reason]}</p>
            {s.refusal.studentName && (
              <p>{fill(t.attendance.banner.owner, { name: <bdi>{s.refusal.studentName}</bdi> })}</p>
            )}
            {s.refusal.currentCode && (
              <p>{fill(t.attendance.banner.currentCode, { code: <bdi>{s.refusal.currentCode}</bdi> })}</p>
            )}
          </div>
        )}
        {s.results?.length === 0 && (
          <p role="status" className="text-sm text-muted-foreground">
            {c.noResults}
          </p>
        )}
        {s.results && s.results.length > 0 && (
          <div className="flex flex-col gap-2">
            <h2 className="text-sm font-bold">{c.results}</h2>
            <ul className="flex flex-col gap-1">
              {s.results.map((r) => (
                <li key={r.id}>
                  <Button
                    type="button"
                    variant="outline"
                    className="h-auto w-full flex-wrap justify-start py-2 text-start whitespace-normal"
                    onClick={() => void find(() => load(r.id))}
                  >
                    <bdi className="font-bold">{r.fullName}</bdi>
                    <bdi>{r.code}</bdi>
                    <bdi className="text-muted-foreground">
                      {localName({ name: r.levelName, nameEn: r.levelNameEn }, locale)}
                    </bdi>
                  </Button>
                </li>
              ))}
            </ul>
          </div>
        )}
        {!ctx && problem}
      </section>

      {done && (
        <section className="flex flex-col gap-3 rounded-xl border border-emerald-600/40 bg-emerald-500/10 p-4">
          <h2 role="status" className="text-xl font-black">
            {interpolate(c.done, { no: done.receiptNo })}
          </h2>
          {ctx && (
            <p>
              <bdi className="font-bold">{ctx.student.name}</bdi> · <bdi>{ctx.student.code}</bdi>
            </p>
          )}
          <p>{fill(c.doneAmount, { amount: money(done.amount) })}</p>
          {ctx && (
            <dl className="grid grid-cols-2 gap-3">
              <Stat label={c.owesNow} value={money(ctx.ledger.owes)} />
              <Stat label={c.creditNow} value={money(ctx.ledger.credit)} />
            </dl>
          )}
          <div className="flex flex-wrap gap-2">
            {canPrint && (
              <Button type="button" autoFocus onClick={() => window.open(receiptHref(locale, done.paymentId), "_blank")}>
                {t.payments.receipt.print}
              </Button>
            )}
            <Button type="button" variant="outline" autoFocus={!canPrint} onClick={() => dispatch({ type: "reset" })}>
              {c.newStudent}
            </Button>
          </div>
        </section>
      )}

      {ctx && !done && (
        <div key={ctx.student.id} className="flex flex-col gap-5">
          <section className="flex flex-col gap-4 rounded-xl bg-card p-4 ring-1 ring-foreground/10">
            <div className="flex flex-col gap-1">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-xl font-black">
                  <bdi>{ctx.student.name}</bdi>
                </h2>
                <span className="sr-only">{c.studentCode}</span>
                <bdi className="text-sm font-bold text-brand-800 dark:text-brand-300">{ctx.student.code}</bdi>
                {!ctx.student.active && <Badge variant="secondary">{c.inactive}</Badge>}
              </div>
              {ctx.student.groups.length === 0 ? (
                <p className="text-sm text-muted-foreground">{c.noGroups}</p>
              ) : (
                <ul aria-label={c.groups} className="text-sm text-muted-foreground">
                  {ctx.student.groups.map((g, i) => (
                    <li key={i}>
                      <bdi>{g}</bdi>
                    </li>
                  ))}
                </ul>
              )}
            </div>
            <dl className="grid grid-cols-2 gap-3">
              <Stat label={c.owes} value={money(ctx.ledger.owes)} />
              <Stat label={c.credit} value={money(ctx.ledger.credit)} />
            </dl>
            {open.length === 0 && <p className="text-sm text-muted-foreground">{c.noCharges}</p>}
            {due.length > 0 && (
              <ChargesTable title={c.dueTitle} rows={due} pick={s.pick} ticked={s.ticked} onTick={tick} />
            )}
            {notDue.length > 0 && (
              <ChargesTable title={c.notDue} rows={notDue} pick={s.pick} ticked={s.ticked} onTick={tick} />
            )}
          </section>

          <section className="flex flex-col gap-4 rounded-xl bg-card p-4 ring-1 ring-foreground/10">
            <div className="flex flex-col gap-1.5">
              <Label htmlFor={`${uid}-amount`}>{c.amount}</Label>
              <Input
                id={`${uid}-amount`}
                autoFocus
                dir="ltr"
                inputMode="decimal"
                autoComplete="off"
                maxLength={20}
                className="h-11 text-start text-xl font-bold md:text-xl"
                value={s.amountText}
                aria-invalid={badAmount}
                aria-describedby={`${uid}-amount-hint`}
                onChange={(e) => dispatch({ type: "amount", text: e.target.value })}
                onKeyDown={(e) => {
                  if (e.key !== "Enter" || e.nativeEvent.isComposing) return;
                  e.preventDefault();
                  void save();
                }}
              />
              <p
                id={`${uid}-amount-hint`}
                className={badAmount ? "text-sm text-destructive" : "text-xs text-muted-foreground"}
              >
                {badAmount ? formatError(t.errors, locale, { code: "invalidAmount" }) : c.amountHint}
              </p>
            </div>
            <div role="group" aria-label={c.chips.label} className="flex flex-wrap gap-2">
              {chips.map(({ chip, value }) => (
                <Button
                  key={chip}
                  type="button"
                  variant="outline"
                  disabled={value === 0}
                  onClick={() => dispatch({ type: "chip", chip })}
                >
                  {c.chips[chip]}
                </Button>
              ))}
            </div>
            {open.length > 0 && (
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  type="button"
                  variant={s.pick ? "default" : "outline"}
                  aria-pressed={s.pick}
                  onClick={() => dispatch({ type: "pick", on: !s.pick })}
                >
                  {c.pick}
                </Button>
                {s.pick && <span className="text-sm text-muted-foreground">{c.pickHint}</span>}
              </div>
            )}
            <div className="flex flex-col gap-1.5">
              <Label htmlFor={`${uid}-note`}>{c.note}</Label>
              <Input
                id={`${uid}-note`}
                maxLength={200}
                autoComplete="off"
                value={s.note}
                onChange={(e) => dispatch({ type: "note", text: e.target.value })}
              />
            </div>
            {confirmLine()}
            {problem}
            <Button
              type="button"
              size="lg"
              className="w-full sm:w-fit"
              disabled={amount === null || saving || finding > 0}
              aria-busy={saving}
              onClick={save}
            >
              {c.save}
            </Button>
          </section>
        </div>
      )}
    </div>
  );
}
