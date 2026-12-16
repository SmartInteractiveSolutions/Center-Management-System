"use client";

import {
  Fragment,
  useEffect,
  useEffectEvent,
  useId,
  useLayoutEffect,
  useReducer,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { toast } from "sonner";
import {
  collectContextAction,
  collectPaymentAction,
  findStudentForCollectAction,
} from "@/app/[lang]/(admin)/admin/payments/actions";
import { optInAction } from "@/app/[lang]/(admin)/admin/payments/requirements/actions";
import { searchStudentsAction } from "@/app/[lang]/(admin)/admin/search-actions";
import { ScanField } from "@/components/scan/ScanField";
import { createPanelKeys, sendsKeyToScan } from "@/components/scan/scan-keys";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { fill } from "@/i18n/fill";
import { formatList } from "@/i18n/format";
import { formatError } from "@/i18n/format-error";
import { useI18n } from "@/i18n/I18nProvider";
import { interpolate } from "@/i18n/interpolate";
import { localName } from "@/i18n/local-name";
import type { ActionResult } from "@/lib/action-result";
import type { ErrorPayload } from "@/lib/errors";
import { createTurns, settledAction } from "@/lib/latest-request";
import { formatMoneyPiasters, parseMoneyToPiasters } from "@/lib/money";
import { parseScannedCode } from "@/lib/student-code";
import type { Refusal } from "@/server/attendance/marks";
import type { CollectContext } from "@/server/payments/collect";
import type { ChargeRow } from "@/server/payments/ledger";
import type { RequirementOffer } from "@/server/payments/requirements";
import type { StudentSearchResult } from "@/server/students/search";
import { amountInput, chargeLabelText, dueDateText, receiptHref } from "./labels";

// «تحصيل الدفع» (spec 2026-12-14-payments-design §5.5): find the student, see what they owe,
// take money, print the receipt. The state lives in a reducer, and the confirm line comes from
// `planPayment`, which spends the money as the server does (`collectPayment`): every open fee
// oldest first, or only the ticked ones in that same order, and the rest is credit.

export type Chip = "owes" | "thisMonth" | "plus1" | "plus2";
export type CollectDone = { paymentId: string; receiptNo: number; amount: number };
/** `refreshed`: a ticked fee was closed meanwhile. `unsure`: the payment may be saved or not. */
export type CollectNotice = "refreshed" | "unsure";
/** «ضيف» didn't go through; `unsure`: the student may be ticked or not. */
export type OfferProblem = { title: string; error: ErrorPayload | "unsure" };

export type CollectState = {
  ctx: CollectContext | null;
  amountText: string;
  /** «اختار بنفسي». */
  pick: boolean;
  ticked: string[];
  note: string;
  done: CollectDone | null;
  /** `ctx`'s balances and fees may be old: they show as "—" and nothing is saved until read again. */
  stale: boolean;
  /** Reading them again failed. */
  balancesFailed: boolean;
  /** A card was scanned while something was saving, and not read. */
  missedScan: boolean;
  /** `?student=` named a student who isn't in this branch. */
  missing: boolean;
  /** The name search's answer, to choose from. */
  results: StudentSearchResult[] | null;
  refusal: Refusal | null;
  error: ErrorPayload | null;
  notice: CollectNotice | null;
  /** Apart from `notice`, so it never hides that a payment may be saved. */
  offerProblem: OfferProblem | null;
};

export type CollectAction =
  | { type: "loaded"; ctx: CollectContext }
  /** The student shown read again: what was typed stays; ticks on closed fees go, and it says so. */
  | { type: "refreshed"; ctx: CollectContext }
  /** The student's balances are being read again, or couldn't be. */
  | { type: "rereading"; studentId: string }
  | { type: "balancesFailed"; studentId: string }
  | { type: "results"; results: StudentSearchResult[] }
  | { type: "refused"; refusal: Refusal }
  | { type: "lookupFailed"; error: ErrorPayload }
  | { type: "amount"; text: string }
  | { type: "chip"; chip: Chip }
  | { type: "pick"; on: boolean }
  | { type: "tick"; chargeId: string; on: boolean }
  | { type: "note"; text: string }
  | { type: "saveFailed"; error: ErrorPayload | null; notice: CollectNotice | null }
  | { type: "saved"; done: CollectDone }
  /** «ضيف» was answered. */
  | { type: "offerAnswered"; problem: OfferProblem | null }
  | { type: "missedScan" }
  | { type: "reset" }
  /** The page was left: the next visit starts over with the student its link opens. */
  | { type: "left"; opened: CollectContext | null; missing: boolean };

export function initialCollectState(ctx: CollectContext | null, missing = false): CollectState {
  return {
    ctx,
    amountText: "",
    pick: false,
    ticked: [],
    note: "",
    done: null,
    stale: false,
    balancesFailed: false,
    missedScan: false,
    missing,
    results: null,
    refusal: null,
    error: null,
    notice: null,
    offerProblem: null,
  };
}

/** The typed amount in piasters, or null when it isn't an amount above 0. */
function parseAmount(text: string): number | null {
  const p = parseMoneyToPiasters(text);
  return p !== null && p > 0 ? p : null;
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
      if (s.ctx?.student.id !== a.ctx.student.id) return s;
      const open = new Set(openCharges(a.ctx).map((c) => c.id));
      const ticked = s.ticked.filter((id) => open.has(id));
      // A save's own answer, when there is one, says more than that a tick went.
      const notice = ticked.length < s.ticked.length && !s.error && !s.notice ? "refreshed" : s.notice;
      return { ...s, ctx: a.ctx, stale: false, balancesFailed: false, ticked, notice };
    }
    case "rereading":
    case "balancesFailed":
      if (s.ctx?.student.id !== a.studentId) return s;
      return { ...s, stale: true, balancesFailed: a.type === "balancesFailed" };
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
      return { ...initialCollectState(s.ctx), done: a.done, stale: true, missedScan: s.missedScan };
    case "offerAnswered":
      return { ...s, offerProblem: a.problem };
    case "missedScan":
      return { ...s, missedScan: true };
    case "reset":
      return initialCollectState(null);
    case "left":
      // Nothing typed is kept, as a payment that may be in must not wait to be saved again. The
      // opened student's balances are from the first visit.
      return { ...initialCollectState(a.opened, a.missing), stale: a.opened !== null };
  }
}

/**
 * What a save's answer does to the screen. No answer (`null`) and `unknown` are the same: the
 * payment may be recorded, so neither says "try again".
 */
export function saveOutcome(
  res: ActionResult<Omit<CollectDone, "amount">> | null,
  amount: number,
): Extract<CollectAction, { type: "saved" | "saveFailed" }> {
  if (res?.ok) return { type: "saved", done: { ...res.data, amount } };
  if (res === null || res.error.code === "unknown") return { type: "saveFailed", error: null, notice: "unsure" };
  return { type: "saveFailed", error: Object.values(res.fieldErrors ?? {})[0] ?? res.error, notice: null };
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

/** In place of an amount that has to be read again. */
const UNKNOWN = "—";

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
  stale,
  onTick,
}: {
  title: string;
  rows: ChargeRow[];
  pick: boolean;
  ticked: string[];
  /** The amounts may be old: "—" in their place. */
  stale: boolean;
  onTick: (chargeId: string, on: boolean) => void;
}) {
  const { t, locale } = useI18n();
  const c = t.payments.collect;
  const money = (p: number) => (stale ? UNKNOWN : <bdi>{formatMoneyPiasters(p, locale)}</bdi>);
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
 * The collect screen for one branch. `initial` is the student opened by `?student=`, `missing`
 * that the student it names isn't in this branch.
 * `canSearch` (`students.view`) adds the name search to the scan field; `canPrint`
 * (`payments.view`) offers the receipt. `initialState` is for tests.
 */
export function CollectScreen({
  initial,
  missing = false,
  canSearch,
  canPrint,
  initialState,
}: {
  initial: CollectContext | null;
  missing?: boolean;
  canSearch: boolean;
  canPrint: boolean;
  initialState?: CollectState;
}) {
  const { t, locale } = useI18n();
  const c = t.payments.collect;
  const uid = useId();
  // As first opened: saving revalidates the page, which sends a new `initial` for the same student.
  const [opened] = useState(initial);
  const [s, dispatch] = useReducer(collectReducer, initialState ?? initialCollectState(initial, missing));
  const [finding, setFinding] = useState(0);
  const [saving, setSaving] = useState(false);
  const [adding, setAdding] = useState(false);
  // Look-ups, balance reads and saves replace each other: only the newest one's answer is shown,
  // however the replies arrive, and none is after the page was left.
  const [turns] = useState(createTurns);
  // Set at once, unlike `saving` and `adding`: a double click never sends the payment or «ضيف»
  // twice, and the two never run together.
  const busy = useRef(false);

  const money = (p: number) => <bdi>{formatMoneyPiasters(p, locale)}</bdi>;
  const balance = (p: number) => (s.stale ? UNKNOWN : money(p));
  const { ctx, done } = s;
  const amount = parseAmount(s.amountText);
  const badAmount = s.amountText.trim() !== "" && amount === null;

  const problemText = ({ error, notice }: Pick<CollectState, "error" | "notice">) =>
    notice ? c[notice] : error && formatError(t.errors, locale, error);
  const offerProblemText = ({ error }: OfferProblem) =>
    error === "unsure" ? c.offers.unsure : formatError(t.errors, locale, error);

  const find = async (look: () => Promise<CollectAction>) => {
    if (busy.current) {
      dispatch({ type: "missedScan" });
      return;
    }
    const current = turns.take();
    setFinding((n) => n + 1);
    try {
      const value = await look();
      if (current()) dispatch(value);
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

  /**
   * Reads the student's balances again; the old ones are hidden until it succeeds. False when it
   * failed or something newer began.
   */
  const reread = async (id: string): Promise<boolean> => {
    const current = turns.take();
    dispatch({ type: "rereading", studentId: id });
    const res = await settledAction(() => collectContextAction(id));
    if (!current()) return false;
    dispatch(res.ok ? { type: "refreshed", ctx: res.data } : { type: "balancesFailed", studentId: id });
    return res.ok;
  };

  const studentId = ctx?.student.id ?? null;
  /** The student on screen; null while the page is hidden. */
  const shownStudent = useRef(studentId);
  useEffect(() => {
    shownStudent.current = studentId;
  }, [studentId]);

  // Next keeps this page mounted (hidden by <Activity>) after it is left, and the same link shows
  // it again. Leaving starts over with the student the link opens and drops answers still to come.
  useLayoutEffect(
    () => () => {
      turns.end();
      shownStudent.current = null;
      dispatch({ type: "left", opened, missing });
    },
    [turns, opened, missing],
  );

  // Shown again: the opened student is read again (another desk may have collected); with none the
  // scan field gets the focus, which `autoFocus` only gives when it mounts.
  const scanBox = useRef<HTMLElement>(null);
  const shownAgain = useEffectEvent(() => {
    if (opened) void reread(opened.student.id);
    else scanBox.current?.querySelector("input")?.focus();
  });
  const seen = useRef(false);
  useEffect(() => {
    if (seen.current) shownAgain();
    seen.current = true;
  }, []);

  // While saving and on the receipt no scan field has the focus: a card's keys would be lost, and
  // its Enter would press «اطبع» again. They are read here as the next card instead.
  const scanned = useEffectEvent(onCode);
  const sending = saving || adding;
  const listening = sending || done !== null;
  useEffect(() => {
    if (!listening) return;
    const keys = createPanelKeys((raw) => scanned(raw));
    const onKey = (e: KeyboardEvent) => {
      if (e.isComposing || document.querySelector('[role="dialog"], [role="alertdialog"]')) return;
      const el = document.activeElement;
      // The payment's own fields are read-only meanwhile: what lands there is a scan.
      const focused = el instanceof HTMLInputElement && el.readOnly ? null : el;
      if (e.key === "Enter" || sendsKeyToScan(e, focused, false)) keys(e, e.timeStamp);
    };
    document.addEventListener("keydown", onKey, true);
    return () => document.removeEventListener("keydown", onKey, true);
  }, [listening]);

  const save = async () => {
    if (busy.current || finding > 0 || !ctx || s.stale || amount === null) return;
    busy.current = true;
    setSaving(true);
    const id = ctx.student.id;
    const current = turns.take();
    // Once per save: balances read late must not unlock the next student's save.
    let locked = true;
    const release = () => {
      if (!locked) return;
      locked = false;
      busy.current = false;
      setSaving(false);
    };
    try {
      const res = await collectPaymentAction({
        studentId: id,
        amount,
        chargeIds: s.pick ? s.ticked : undefined,
        note: s.note.trim() || null,
      }).catch(() => null);
      const outcome = saveOutcome(res, amount);
      const shown = current();
      if (!shown) {
        // The page was left meanwhile, so the answer is told wherever the cashier is now.
        const whose = { name: <bdi>{ctx.student.name}</bdi>, amount: money(amount) };
        if (outcome.type === "saved") {
          toast.success(fill(c.leftSaved, { ...whose, no: outcome.done.receiptNo }));
        } else {
          toast.error(
            fill(c.leftProblem, { ...whose, problem: problemText(outcome) }),
            outcome.notice === "unsure"
              ? { duration: Infinity, action: { label: c.dismiss, onClick: () => {} } }
              : { duration: 20_000 },
          );
        }
      } else {
        dispatch(outcome);
      }
      // The receipt is up: the next card can be scanned while the balances are read.
      if (outcome.type === "saved") release();
      // With another student on screen, or the page hidden, these balances are nobody's to show.
      const fresh = shownStudent.current === id && (await reread(id));
      if (shown && fresh && res?.ok === false && res.error.code === "chargeNotOpen") {
        dispatch({ type: "saveFailed", error: null, notice: "refreshed" });
      }
    } finally {
      release();
    }
  };

  const amountBox = useRef<HTMLInputElement>(null);

  /** «ضيف»: ticks the student, then reads their fees again, so the new one can be paid at once. */
  const addOffer = async (offer: RequirementOffer) => {
    if (busy.current || finding > 0 || !ctx || s.stale) return;
    busy.current = true;
    setAdding(true);
    const { id, name } = ctx.student;
    const current = turns.take();
    // No answer and `unknown` are the same: the student may be ticked, so neither says "try again".
    const res = await settledAction(() => optInAction(offer.requirementId, id));
    const problem: OfferProblem | null = res.ok
      ? null
      : { title: offer.title, error: res.error.code === "unknown" ? "unsure" : res.error };
    const shown = current();
    const whose = { title: <bdi>{offer.title}</bdi>, name: <bdi>{name}</bdi> };
    if (shown) dispatch({ type: "offerAnswered", problem });
    if (!problem) {
      toast.success(fill(c.offers.added, whose));
    } else if (!shown) {
      // The page was left meanwhile, so the answer is told wherever the cashier is now.
      toast.error(
        fill(c.offers.leftProblem, { ...whose, problem: offerProblemText(problem) }),
        problem.error === "unsure"
          ? { duration: Infinity, action: { label: c.dismiss, onClick: () => {} } }
          : { duration: 20_000 },
      );
    }
    // A card can be scanned again; until the fees are read nothing can be saved or added.
    busy.current = false;
    setAdding(false);
    if (shownStudent.current !== id) return;
    const fresh = await reread(id);
    // The pressed button is gone: on to the amount, unless the cashier is already typing.
    if (fresh && amountBox.current && !(document.activeElement instanceof HTMLInputElement)) amountBox.current.focus();
  };

  const confirmLine = () => {
    if (!ctx || s.stale || amount === null) return null;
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
      {problemText(s)}
    </p>
  );

  const balancesFailed = ctx && s.balancesFailed && (
    <div
      role="alert"
      className="flex flex-wrap items-center gap-3 rounded-lg border border-destructive/40 bg-destructive/10 p-3 font-medium text-destructive"
    >
      <p>{c.balancesFailed}</p>
      <Button type="button" variant="outline" disabled={finding > 0} onClick={() => void reread(ctx.student.id)}>
        {c.balancesRetry}
      </Button>
    </div>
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
        ref={scanBox}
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
        {s.missedScan && (
          <p role="alert" className="rounded-lg border border-destructive/40 bg-destructive/10 p-3 font-medium text-destructive">
            {c.scanAgain}
          </p>
        )}
        {s.missing && (
          <p role="alert" className="rounded-lg bg-destructive/10 p-3 text-sm font-medium text-destructive">
            {c.notFound}
          </p>
        )}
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
              <Stat label={c.owesNow} value={balance(ctx.ledger.owes)} />
              <Stat label={c.creditNow} value={balance(ctx.ledger.credit)} />
            </dl>
          )}
          {balancesFailed}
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
              <Stat label={c.owes} value={balance(ctx.ledger.owes)} />
              <Stat label={c.credit} value={balance(ctx.ledger.credit)} />
            </dl>
            {balancesFailed}
            {open.length === 0 && !s.stale && <p className="text-sm text-muted-foreground">{c.noCharges}</p>}
            {due.length > 0 && (
              <ChargesTable title={c.dueTitle} rows={due} pick={s.pick} ticked={s.ticked} stale={s.stale} onTick={tick} />
            )}
            {notDue.length > 0 && (
              <ChargesTable title={c.notDue} rows={notDue} pick={s.pick} ticked={s.ticked} stale={s.stale} onTick={tick} />
            )}
            {ctx.offers.length > 0 && (
              <div className="flex flex-col gap-2">
                <h3 className="font-bold">{c.offers.title}</h3>
                <ul className="flex flex-col gap-1">
                  {ctx.offers.map((o) => (
                    <li
                      key={o.requirementId}
                      className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg bg-muted/50 px-3 py-2 text-sm"
                    >
                      <bdi className="font-medium">{o.title}</bdi>
                      <span className="font-bold">{balance(o.amount)}</span>
                      <span className="me-auto text-muted-foreground">{dueDateText(o.dueDate, locale)}</span>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        aria-label={interpolate(c.offers.addOf, { title: o.title })}
                        disabled={sending || finding > 0 || s.stale}
                        onClick={() => void addOffer(o)}
                      >
                        {c.offers.add}
                      </Button>
                    </li>
                  ))}
                </ul>
              </div>
            )}
            {s.offerProblem && (
              <p
                role="alert"
                className="rounded-lg border border-destructive/40 bg-destructive/10 p-3 font-medium text-destructive"
              >
                {fill(c.offers.problem, { title: <bdi>{s.offerProblem.title}</bdi>, problem: offerProblemText(s.offerProblem) })}
              </p>
            )}
          </section>

          <section className="flex flex-col gap-4 rounded-xl bg-card p-4 ring-1 ring-foreground/10">
            <div className="flex flex-col gap-1.5">
              <Label htmlFor={`${uid}-amount`}>{c.amount}</Label>
              <Input
                id={`${uid}-amount`}
                ref={amountBox}
                autoFocus
                dir="ltr"
                inputMode="decimal"
                autoComplete="off"
                maxLength={20}
                className="h-11 text-start text-xl font-bold md:text-xl"
                value={s.amountText}
                readOnly={sending}
                aria-invalid={badAmount}
                aria-describedby={`${uid}-amount-hint`}
                onChange={(e) => dispatch({ type: "amount", text: e.target.value })}
                onKeyDown={(e) => {
                  if (e.key !== "Enter" || e.nativeEvent.isComposing) return;
                  e.preventDefault();
                  // A held Enter never saves again after a save that failed.
                  if (!e.repeat) void save();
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
                  disabled={value === 0 || s.stale}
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
                readOnly={sending}
                onChange={(e) => dispatch({ type: "note", text: e.target.value })}
              />
            </div>
            {confirmLine()}
            {problem}
            <Button
              type="button"
              size="lg"
              className="w-full sm:w-fit"
              disabled={amount === null || sending || finding > 0 || s.stale}
              aria-busy={saving}
              onKeyDown={(e) => {
                if (e.repeat) e.preventDefault();
              }}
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
