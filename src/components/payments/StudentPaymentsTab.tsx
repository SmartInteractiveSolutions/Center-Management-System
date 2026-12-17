"use client";

import { PrinterIcon } from "lucide-react";
import Link from "next/link";
import { useEffect, useEffectEvent, useLayoutEffect, useReducer, useRef, useState } from "react";
import { toast } from "sonner";
import {
  adjustChargeAction,
  refundCreditAction,
  studentMoneyAction,
  voidPaymentAction,
  waiveChargeAction,
} from "@/app/[lang]/(admin)/admin/payments/actions";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { localizePath } from "@/i18n/config";
import { fill } from "@/i18n/fill";
import { formatError } from "@/i18n/format-error";
import { useI18n } from "@/i18n/I18nProvider";
import { interpolate } from "@/i18n/interpolate";
import type { ActionResult } from "@/lib/action-result";
import type { ErrorPayload } from "@/lib/errors";
import { createTurns, settledAction } from "@/lib/latest-request";
import { formatMoneyPiasters } from "@/lib/money";
import type { ChargeRow } from "@/server/payments/ledger";
import type { StudentMoney } from "@/server/payments/student-money";
import { FixDialog, fixDone, fixTitle, type Fix, type FixInput } from "./FixDialogs";
import { cairoDateTime, chargeLabelText, dueDateText, receiptHref } from "./labels";

// The student profile's «المدفوعات» tab (spec 2026-12-14-payments-design §5.9): «عليه» and
// «رصيد», the fees, the receipts and the refunds, newest first, with the fixes of §5.7. After
// every fix the server answered or may have run, the money is read again; until it is, the
// amounts are hidden and nothing can be fixed.

/** What the viewer may do here: all false in "All branches", where money can't be written. */
export type MoneyRights = { add: boolean; edit: boolean; delete: boolean };

/** A fix that didn't go through, or (`unsure`) may have. */
export type FixProblem = { fix: Fix; error: ErrorPayload | "unsure" };

export type MoneyState = {
  money: StudentMoney;
  /** The open dialog's fix. */
  fix: Fix | null;
  /** Why what was typed in it was refused. */
  error: ErrorPayload | null;
  /** The last fix's, shown above the lists. */
  problem: FixProblem | null;
  /** `money` may be old: its amounts show as "—" and nothing can be fixed until it is read again. */
  stale: boolean;
  /** Reading it again failed. */
  failed: boolean;
};

export type MoneyAction =
  /** The server rendered the page again. */
  | { type: "page"; money: StudentMoney }
  | { type: "open"; fix: Fix }
  | { type: "close" }
  | { type: "invalid"; error: ErrorPayload }
  /** The fix was answered: done (no problem), refused or unsure. The money has to be read again. */
  | { type: "settled"; problem: FixProblem | null }
  | { type: "rereading" }
  | { type: "read"; money: StudentMoney }
  | { type: "readFailed" }
  /** The page was left. */
  | { type: "left" };

export function initialMoneyState(money: StudentMoney): MoneyState {
  return { money, fix: null, error: null, problem: null, stale: false, failed: false };
}

export function moneyReducer(s: MoneyState, a: MoneyAction): MoneyState {
  switch (a.type) {
    case "page":
      return { ...s, money: a.money };
    case "open":
      return { ...s, fix: a.fix, error: null, problem: null };
    case "close":
      return { ...s, fix: null, error: null };
    case "invalid":
      return { ...s, error: a.error };
    case "settled":
      return { ...s, fix: null, error: null, problem: a.problem, stale: true, failed: false };
    case "rereading":
      return { ...s, stale: true, failed: false };
    case "read":
      return { ...s, money: a.money, stale: false, failed: false };
    case "readFailed":
      return { ...s, stale: true, failed: true };
    case "left":
      // A dialog must never come back with an old amount or reason.
      return { ...initialMoneyState(s.money), stale: true };
  }
}

/** Runs a fix; forgiving answers with the amount forgiven. */
function runFix(studentId: string, fix: Fix, { amount, reason }: FixInput): Promise<ActionResult<number | void>> {
  switch (fix.kind) {
    case "void":
      return voidPaymentAction(fix.paymentId, reason);
    case "waive":
      return waiveChargeAction(fix.charge.id, reason);
    case "adjust":
      return adjustChargeAction(fix.charge.id, amount ?? 0, reason);
    case "refund":
      return refundCreditAction(studentId, amount ?? 0, reason);
  }
}

const STATUS_VARIANT = {
  paid: "default",
  partial: "outline",
  open: "destructive",
  waived: "secondary",
  notDue: "outline",
} as const;

/** The status shown: a fee nothing was paid of is "not due" until its day comes. */
const shownStatus = (c: ChargeRow) => (c.status === "open" && !c.due ? "notDue" : c.status);

/** In place of an amount that has to be read again. */
const UNKNOWN = "—";

const CARD = "flex flex-col gap-3 rounded-xl bg-card p-4 ring-1 ring-foreground/10";

/**
 * The tab. `chooseBranch` asks for one branch when the viewer could act in one. `initialState`
 * is for tests.
 */
export function StudentPaymentsTab({
  student,
  money: initial,
  rights,
  chooseBranch,
  initialState,
}: {
  student: { id: string; name: string; deleted: boolean };
  money: StudentMoney;
  rights: MoneyRights;
  chooseBranch: boolean;
  initialState?: MoneyState;
}) {
  const { t, locale } = useI18n();
  const p = t.payments;
  const s = p.student;
  const [state, dispatch] = useReducer(moneyReducer, initialState ?? initialMoneyState(initial));
  const [saving, setSaving] = useState(false);
  // The page rendered again (a fix, or a change in another tab of the profile): show its money.
  const [page, setPage] = useState(initial);
  if (page !== initial) {
    setPage(initial);
    dispatch({ type: "page", money: initial });
  }
  // Reads replace each other: only the newest one's answer is shown, and none after leaving.
  const [turns] = useState(createTurns);
  // Set at once, unlike `saving`: a double click never sends a fix twice.
  const busy = useRef(false);
  // A fix's answer belongs to the visit it was sent in: leaving ends it. `hidden` is now.
  const [visits] = useState(createTurns);
  const hidden = useRef(false);

  const reread = async () => {
    const current = turns.take();
    dispatch({ type: "rereading" });
    const res = await settledAction(() => studentMoneyAction(student.id));
    if (current()) dispatch(res.ok ? { type: "read", money: res.data } : { type: "readFailed" });
  };

  // Next keeps this page mounted (hidden by <Activity>) after it is left. Leaving closes the
  // dialog, drops what was typed and any answer still to come; coming back reads the money again
  // (it may have been collected meanwhile).
  useLayoutEffect(() => {
    hidden.current = false;
    return () => {
      hidden.current = true;
      visits.end();
      turns.end();
      dispatch({ type: "left" });
    };
  }, [turns, visits]);
  const shownAgain = useEffectEvent(() => void reread());
  const seen = useRef(false);
  useEffect(() => {
    if (seen.current) shownAgain();
    seen.current = true;
  }, []);

  const submit = async (input: FixInput) => {
    const { fix } = state;
    if (busy.current || state.stale || !fix) return;
    busy.current = true;
    setSaving(true);
    const sameVisit = visits.take();
    try {
      // No answer and `unknown` are the same: the fix may be recorded, so neither says "try again".
      const res = await settledAction(() => runFix(student.id, fix, input));
      const shown = sameVisit();
      const name = <bdi>{student.name}</bdi>;
      if (res.ok) {
        const amount = typeof res.data === "number" ? res.data : input.amount;
        toast.success(fill(p.fix.done, { name, what: fixDone(t, locale, fix, amount) }));
        if (shown) dispatch({ type: "settled", problem: null });
      } else {
        const refusedField = Object.values(res.fieldErrors ?? {})[0];
        if (shown && refusedField) {
          dispatch({ type: "invalid", error: refusedField });
          return;
        }
        const unsure = res.error.code === "unknown";
        if (shown) {
          dispatch({ type: "settled", problem: { fix, error: unsure ? "unsure" : res.error } });
        } else {
          // The page was left meanwhile, so the answer is told wherever the person is now.
          const problem = unsure ? p.fix.leftUnsure : formatError(t.errors, locale, refusedField ?? res.error);
          toast.error(
            fill(p.fix.leftProblem, { name, what: fixTitle(t, locale, fix), problem }),
            unsure
              ? { duration: Infinity, action: { label: p.collect.dismiss, onClick: () => {} } }
              : { duration: 20_000 },
          );
        }
      }
      if (!hidden.current) await reread();
    } finally {
      busy.current = false;
      setSaving(false);
    }
  };

  const { ledger, receipts, refunds } = state.money;
  const money = (v: number) => (state.stale ? UNKNOWN : <bdi>{formatMoneyPiasters(v, locale)}</bdi>);
  const when = (iso: string) => {
    const at = cairoDateTime(iso, locale);
    return (
      <>
        {at.date} · <bdi dir="ltr">{at.time}</bdi>
      </>
    );
  };
  /** A button that opens a fix's dialog; `of` names its row, for screen readers. */
  const fixButton = (fix: Fix, of?: string) => (
    <Button
      type="button"
      size="sm"
      variant="outline"
      disabled={state.stale || saving}
      aria-label={of && `${p.fix[fix.kind].action}: ${of}`}
      onClick={() => dispatch({ type: "open", fix })}
    >
      {p.fix[fix.kind].action}
    </Button>
  );
  const totals = [
    { label: p.collect.owes, value: ledger.owes },
    { label: p.collect.credit, value: ledger.credit },
  ];

  return (
    <>
      <section aria-labelledby="student-payments" className={CARD}>
        <div className="flex flex-wrap items-center gap-2">
          <h2 id="student-payments" className="me-auto text-lg font-bold">
            {s.title}
          </h2>
          {rights.delete && ledger.credit > 0 && fixButton({ kind: "refund", credit: ledger.credit })}
          {rights.add && !student.deleted && (
            <Button asChild size="sm">
              <Link href={localizePath(locale, `/admin/payments/collect?student=${student.id}`)}>{s.collect}</Link>
            </Button>
          )}
        </div>
        {chooseBranch && <p className="text-sm text-muted-foreground">{s.chooseBranch}</p>}
        <dl className="grid grid-cols-2 gap-3">
          {totals.map(({ label, value }) => (
            <div key={label} className="rounded-lg bg-muted/50 p-3">
              <dt className="text-xs text-muted-foreground">{label}</dt>
              <dd className="text-xl font-bold tabular-nums">{money(value)}</dd>
            </div>
          ))}
        </dl>
        {state.problem && (
          <p
            role="alert"
            className="rounded-lg border border-destructive/40 bg-destructive/10 p-3 font-medium text-destructive"
          >
            {fill(p.fix.problem, {
              what: fixTitle(t, locale, state.problem.fix),
              problem:
                state.problem.error === "unsure" ? p.fix.unsure : formatError(t.errors, locale, state.problem.error),
            })}
          </p>
        )}
        {state.failed && (
          <div
            role="alert"
            className="flex flex-wrap items-center gap-3 rounded-lg border border-destructive/40 bg-destructive/10 p-3 font-medium text-destructive"
          >
            <p>{s.balancesFailed}</p>
            <Button type="button" variant="outline" onClick={() => void reread()}>
              {p.collect.balancesRetry}
            </Button>
          </div>
        )}
      </section>

      <section aria-labelledby="student-fees" className={CARD}>
        <h3 id="student-fees" className="font-bold">
          {s.feesTitle}
        </h3>
        {ledger.charges.length === 0 && !state.stale && <p className="text-sm text-muted-foreground">{s.noFees}</p>}
        {ledger.charges.length > 0 && (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{p.collect.col.what}</TableHead>
                <TableHead>{s.statusCol}</TableHead>
                <TableHead>{p.collect.col.amount}</TableHead>
                <TableHead>{p.collect.col.paid}</TableHead>
                <TableHead>{p.collect.col.remaining}</TableHead>
                <TableHead>{p.collect.col.due}</TableHead>
                {rights.edit && <TableHead>{s.actionsCol}</TableHead>}
              </TableRow>
            </TableHeader>
            <TableBody>
              {ledger.charges.map((c) => {
                const label = chargeLabelText(c.label, locale);
                const status = shownStatus(c);
                return (
                  <TableRow key={c.id}>
                    <TableCell className="min-w-48 whitespace-normal">
                      <bdi>{label}</bdi>
                    </TableCell>
                    <TableCell className="whitespace-normal">
                      {state.stale ? UNKNOWN : <Badge variant={STATUS_VARIANT[status]}>{s.status[status]}</Badge>}
                      {!state.stale && c.waiveReason && (
                        <p className="mt-1 min-w-40 text-xs text-muted-foreground">
                          <bdi>{c.waiveReason}</bdi>
                        </p>
                      )}
                    </TableCell>
                    <TableCell>{money(c.amount)}</TableCell>
                    <TableCell>{money(c.paid)}</TableCell>
                    <TableCell className="font-bold">{money(c.remaining)}</TableCell>
                    <TableCell>{dueDateText(c.dueDate, locale)}</TableCell>
                    {rights.edit && (
                      <TableCell>
                        <span className="flex gap-1">
                          {c.remaining > 0 && fixButton({ kind: "waive", charge: c }, label)}
                          {c.status !== "waived" && fixButton({ kind: "adjust", charge: c }, label)}
                        </span>
                      </TableCell>
                    )}
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        )}
      </section>

      <section aria-labelledby="student-receipts" className={CARD}>
        <h3 id="student-receipts" className="font-bold">
          {s.receiptsTitle}
        </h3>
        {receipts.length === 0 && !state.stale && <p className="text-sm text-muted-foreground">{s.noReceipts}</p>}
        {receipts.length > 0 && (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{p.list.col.no}</TableHead>
                <TableHead>{p.list.col.date}</TableHead>
                <TableHead>{p.list.col.amount}</TableHead>
                <TableHead>{p.list.col.by}</TableHead>
                <TableHead>
                  <span className="sr-only">{s.actionsCol}</span>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {receipts.map((r) => (
                <TableRow key={r.paymentId}>
                  <TableCell>
                    <span className="flex items-center gap-2">
                      <Link
                        href={localizePath(locale, `/receipt/${r.paymentId}`)}
                        target="_blank"
                        prefetch={false}
                        aria-label={interpolate(p.list.open, { no: r.receiptNo })}
                        className="font-bold underline underline-offset-4"
                      >
                        {r.receiptNo}
                      </Link>
                      {r.voided && <Badge variant="destructive">{p.list.voided}</Badge>}
                    </span>
                  </TableCell>
                  <TableCell>{when(r.receivedAt)}</TableCell>
                  <TableCell className={r.voided ? "text-muted-foreground line-through" : "font-bold"}>
                    {money(r.amount)}
                  </TableCell>
                  <TableCell>{r.receivedBy && <bdi>{r.receivedBy}</bdi>}</TableCell>
                  <TableCell>
                    <span className="flex items-center justify-end gap-1">
                      {rights.delete &&
                        !r.voided &&
                        fixButton(
                          { kind: "void", paymentId: r.paymentId, receiptNo: r.receiptNo, amount: r.amount },
                          interpolate(p.receipt.title, { no: r.receiptNo }),
                        )}
                      <Button asChild size="icon-sm" variant="ghost">
                        <Link
                          href={receiptHref(locale, r.paymentId)}
                          target="_blank"
                          prefetch={false}
                          aria-label={interpolate(s.reprint, { no: r.receiptNo })}
                        >
                          <PrinterIcon aria-hidden />
                        </Link>
                      </Button>
                    </span>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </section>

      {refunds.length > 0 && (
        <section aria-labelledby="student-refunds" className={CARD}>
          <h3 id="student-refunds" className="font-bold">
            {s.refundsTitle}
          </h3>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{p.list.col.date}</TableHead>
                <TableHead>{p.list.col.amount}</TableHead>
                <TableHead>{s.refundReason}</TableHead>
                <TableHead>{s.refundedBy}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {refunds.map((r, i) => (
                <TableRow key={`${r.at}-${i}`}>
                  <TableCell>{when(r.at)}</TableCell>
                  <TableCell className="font-bold">{money(r.amount)}</TableCell>
                  <TableCell className="min-w-40 whitespace-normal">
                    <bdi>{r.reason}</bdi>
                  </TableCell>
                  <TableCell>{r.by && <bdi>{r.by}</bdi>}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </section>
      )}

      <FixDialog
        fix={state.fix}
        studentName={student.name}
        saving={saving}
        error={state.error}
        onClose={() => dispatch({ type: "close" })}
        onSubmit={submit}
      />
    </>
  );
}
