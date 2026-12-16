"use client";

import { Trash2Icon } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useEffectEvent, useLayoutEffect, useReducer, useRef, useState } from "react";
import { toast } from "sonner";
import {
  deleteRequirementAction,
  optInAction,
  optOutAction,
  requirementAction,
} from "@/app/[lang]/(admin)/admin/payments/requirements/actions";
import { ConfirmDialog } from "@/components/forms/ConfirmDialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { localizePath } from "@/i18n/config";
import { fill } from "@/i18n/fill";
import { formatNumber } from "@/i18n/format";
import { formatError } from "@/i18n/format-error";
import { useI18n } from "@/i18n/I18nProvider";
import { interpolate } from "@/i18n/interpolate";
import { localName } from "@/i18n/local-name";
import type { ErrorPayload } from "@/lib/errors";
import { createTurns, settledAction } from "@/lib/latest-request";
import { formatMoneyPiasters } from "@/lib/money";
import type { RequirementDetail, RequirementState } from "@/server/payments/requirements";
import type { GroupOption, LevelOption } from "@/server/students/student-reads";
import { dueDateText, requirementTargetText } from "./labels";
import { RequirementDialog } from "./RequirementForm";

// One of «متطلبات الدفع» (spec 2026-12-14-payments-design §5.8): what it is, how many paid and
// how much, and its students, with ticks for an optional one. After every change the server
// answered or may have made, it is read again; until it is, the figures are hidden and nothing
// can be changed, as on the profile's «المدفوعات» tab.

type Student = RequirementDetail["students"][number];

/** A tick that didn't go through (`name`), or a deletion; `unsure`: it may have. */
export type RequirementProblem = { name: string | null; error: ErrorPayload | "unsure" };

export type RequirementPageState = {
  detail: RequirementDetail;
  problem: RequirementProblem | null;
  /** `detail` may be old: its figures show as "—" and nothing can be changed until it is read again. */
  stale: boolean;
  /** Reading it again failed. */
  failed: boolean;
  /** It isn't there any more. */
  gone: boolean;
};

export type RequirementPageAction =
  /** The server rendered the page again. */
  | { type: "page"; detail: RequirementDetail }
  /** A change was answered: done (no problem), refused or unsure. It has to be read again. */
  | { type: "settled"; problem: RequirementProblem | null }
  | { type: "rereading" }
  | { type: "read"; detail: RequirementDetail }
  | { type: "readFailed"; error: ErrorPayload }
  /** The page was left. */
  | { type: "left" };

export const initialRequirementState = (detail: RequirementDetail): RequirementPageState => ({
  detail,
  problem: null,
  stale: false,
  failed: false,
  gone: false,
});

export function requirementReducer(s: RequirementPageState, a: RequirementPageAction): RequirementPageState {
  switch (a.type) {
    case "page":
      return { ...s, detail: a.detail };
    case "settled":
      return { ...s, problem: a.problem, stale: true, failed: false };
    case "rereading":
      return { ...s, stale: true, failed: false };
    case "read":
      return { ...s, detail: a.detail, stale: false, failed: false, gone: false };
    case "readFailed": {
      const gone = a.error.code === "notFound";
      return { ...s, stale: true, failed: !gone, gone };
    }
    case "left":
      return { ...initialRequirementState(s.detail), stale: true };
  }
}

const STATES: RequirementState[] = ["paid", "partial", "open", "waived", "notTicked"];
const STATE_VARIANT = {
  paid: "default",
  partial: "outline",
  open: "destructive",
  waived: "secondary",
  notTicked: "secondary",
} as const;

/** In place of a figure that has to be read again. */
const UNKNOWN = "—";
const CARD = "flex flex-col gap-4 rounded-xl bg-card p-4 ring-1 ring-foreground/10";
const ALERT = "rounded-lg border border-destructive/40 bg-destructive/10 p-3 font-medium text-destructive";

/**
 * The page's content. `options` (with `payments.edit`, in one branch) allows changing it;
 * `canSeeStudents` links the profiles; `chooseBranch` asks for one branch when the viewer could
 * change it in one. `initialState` is for tests.
 */
export function RequirementStudents({
  detail: initial,
  options,
  today,
  canSeeStudents,
  showBranch,
  chooseBranch,
  initialState,
}: {
  detail: RequirementDetail;
  options: { levels: LevelOption[]; groups: GroupOption[] } | null;
  today: string;
  canSeeStudents: boolean;
  showBranch: boolean;
  chooseBranch: boolean;
  initialState?: RequirementPageState;
}) {
  const { t, locale } = useI18n();
  const r = t.payments.requirements;
  const s = r.students;
  const router = useRouter();
  const [state, dispatch] = useReducer(requirementReducer, initialState ?? initialRequirementState(initial));
  const [saving, setSaving] = useState(false);
  // The page rendered again (a change here, or a refresh): show what it read.
  const [page, setPage] = useState(initial);
  if (page !== initial) {
    setPage(initial);
    dispatch({ type: "page", detail: initial });
  }
  const { requirement, students } = state.detail;
  const id = requirement.id;
  // Reads replace each other: only the newest one's answer is shown, and none after leaving.
  const [turns] = useState(createTurns);
  // Set at once, unlike `saving`: a double click never sends a change twice.
  const busy = useRef(false);
  // A change's answer belongs to the visit it was sent in: leaving ends it. `hidden` is now.
  const [visits] = useState(createTurns);
  const hidden = useRef(false);

  const reread = async () => {
    const current = turns.take();
    dispatch({ type: "rereading" });
    const res = await settledAction(() => requirementAction(id));
    if (current()) dispatch(res.ok ? { type: "read", detail: res.data } : { type: "readFailed", error: res.error });
  };

  // Next keeps this page mounted (hidden by <Activity>) after it is left: leaving drops the
  // answers still to come, and coming back reads it again (money may have come in meanwhile).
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

  const title = <bdi>{requirement.title}</bdi>;
  const problemNode = ({ name, error }: RequirementProblem) => {
    const text = error !== "unsure" ? formatError(t.errors, locale, error) : name === null ? r.remove.unsure : s.unsure;
    return name === null ? text : fill(s.problem, { name: <bdi>{name}</bdi>, problem: text });
  };

  /** Sends one change, tells how it went, and reads the page again. */
  const change = async (
    call: () => ReturnType<typeof optInAction>,
    name: string | null,
    onDone: (shown: boolean) => void,
  ) => {
    if (busy.current || state.stale) return;
    busy.current = true;
    setSaving(true);
    const sameVisit = visits.take();
    try {
      // No answer and `unknown` are the same: it may be recorded, so neither says "try again".
      const res = await settledAction(call);
      const shown = sameVisit();
      if (res.ok) {
        onDone(shown);
        if (shown) dispatch({ type: "settled", problem: null });
        // Deleted: there is nothing left to read, and nothing to change while the list opens.
        if (name === null) return;
      } else {
        const unsure = res.error.code === "unknown";
        const problem: RequirementProblem = { name, error: unsure ? "unsure" : res.error };
        if (shown) {
          dispatch({ type: "settled", problem });
        } else {
          // The page was left meanwhile, so the answer is told wherever the person is now.
          toast.error(
            fill(r.form.leftProblem, { title, problem: problemNode(problem) }),
            unsure
              ? { duration: Infinity, action: { label: t.payments.collect.dismiss, onClick: () => {} } }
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

  const tick = (student: Student, on: boolean) =>
    change(
      () => (on ? optInAction(id, student.studentId) : optOutAction(id, student.studentId)),
      student.name,
      () => {
        toast.success(fill(on ? s.ticked : s.unticked, { title, name: <bdi>{student.name}</bdi> }));
      },
    );
  const list = localizePath(locale, "/admin/payments/requirements");
  const remove = () =>
    change(
      () => deleteRequirementAction(id),
      null,
      (shown) => {
        toast.success(fill(r.remove.done, { title }));
        if (shown) router.push(list);
      },
    );

  if (state.gone) {
    return (
      <div role="alert" className={CARD}>
        <p className="font-medium">{s.gone}</p>
        <Link href={list} className="w-fit text-sm underline underline-offset-4">
          {r.back}
        </Link>
      </div>
    );
  }

  const money = (v: number) => (state.stale ? UNKNOWN : <bdi>{formatMoneyPiasters(v, locale)}</bdi>);
  const inState = (x: RequirementState) => students.filter((k) => k.state === x).length;
  const locked = state.stale || saving;
  const canTick = options !== null && requirement.optional;

  return (
    <>
      <section className={CARD}>
        <div className="flex flex-wrap items-center gap-2">
          <h1 className="text-2xl font-black">{title}</h1>
          <Badge variant="secondary" className="me-auto">
            {requirement.optional ? r.optional : r.required}
          </Badge>
          {options && (
            <>
              <RequirementDialog
                editing={requirement}
                options={options}
                today={today}
                canSearch={canSeeStudents}
                inIds={new Set(students.map((k) => k.studentId))}
                disabled={locked}
                onSettled={() => void reread()}
              />
              <ConfirmDialog
                title={r.remove.title}
                body={fill(r.remove.body, {
                  title,
                  count: formatNumber(students.length - inState("notTicked"), locale),
                })}
                confirmLabel={r.remove.confirm}
                destructive
                onConfirm={() => void remove()}
              >
                <Button type="button" variant="destructive" disabled={locked}>
                  <Trash2Icon aria-hidden />
                  {r.remove.action}
                </Button>
              </ConfirmDialog>
            </>
          )}
        </div>
        {chooseBranch && <p className="text-sm text-muted-foreground">{r.chooseBranch}</p>}
        <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-sm">
          <dt className="text-muted-foreground">{r.col.target}</dt>
          <dd>
            <bdi>{requirementTargetText(r, requirement)}</bdi>
          </dd>
          <dt className="text-muted-foreground">{r.col.amount}</dt>
          <dd className="font-bold">{money(requirement.amount)}</dd>
          <dt className="text-muted-foreground">{r.col.due}</dt>
          <dd>{state.stale ? UNKNOWN : dueDateText(requirement.dueDate, locale)}</dd>
          {showBranch && (
            <>
              <dt className="text-muted-foreground">{r.col.branch}</dt>
              <dd>
                <bdi>{localName({ name: requirement.branchName, nameEn: requirement.branchNameEn }, locale)}</bdi>
              </dd>
            </>
          )}
        </dl>
        <dl aria-label={s.counts} className="grid grid-cols-2 gap-3 sm:grid-cols-3">
          <div className="rounded-lg bg-muted/50 p-3">
            <dt className="text-xs text-muted-foreground">{s.collected}</dt>
            <dd className="text-xl font-bold tabular-nums">{money(students.reduce((sum, k) => sum + k.paid, 0))}</dd>
          </div>
          {STATES.filter((x) => x !== "notTicked" || requirement.optional).map((x) => (
            <div key={x} className="rounded-lg bg-muted/50 p-3">
              <dt className="text-xs text-muted-foreground">{s.state[x]}</dt>
              <dd className="text-xl font-bold tabular-nums">
                {state.stale ? UNKNOWN : formatNumber(inState(x), locale)}
              </dd>
            </div>
          ))}
        </dl>
        {state.problem && (
          <p role="alert" className={ALERT}>
            {problemNode(state.problem)}
          </p>
        )}
        {state.failed && (
          <div role="alert" className={`flex flex-wrap items-center gap-3 ${ALERT}`}>
            <p>{s.failed}</p>
            <Button type="button" variant="outline" onClick={() => void reread()}>
              {s.retry}
            </Button>
          </div>
        )}
      </section>

      <section aria-labelledby="requirement-students" className={CARD}>
        <h2 id="requirement-students" className="text-lg font-bold">
          {s.title}
        </h2>
        {canTick && <p className="text-sm text-muted-foreground">{s.tickHint}</p>}
        {students.length === 0 ? (
          !state.stale && <p className="text-sm text-muted-foreground">{s.none}</p>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                {canTick && <TableHead className="text-start">{s.col.tick}</TableHead>}
                <TableHead className="text-start">{s.col.student}</TableHead>
                <TableHead className="text-start">{s.col.state}</TableHead>
                <TableHead className="text-start">{s.col.amount}</TableHead>
                <TableHead className="text-start">{s.col.paid}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {students.map((k) => (
                <TableRow key={k.studentId}>
                  {canTick && (
                    <TableCell>
                      <input
                        type="checkbox"
                        className="size-4 accent-primary"
                        checked={k.state !== "notTicked"}
                        // Paid or forgiven can't be unticked.
                        disabled={locked || (k.state !== "open" && k.state !== "notTicked")}
                        aria-label={interpolate(s.tick, { name: k.name })}
                        onChange={(e) => void tick(k, e.target.checked)}
                      />
                    </TableCell>
                  )}
                  <TableCell className="min-w-48 whitespace-normal">
                    {canSeeStudents ? (
                      <Link
                        href={localizePath(locale, `/admin/students/${k.studentId}`)}
                        prefetch={false}
                        className="font-medium underline underline-offset-4"
                      >
                        <bdi>{k.name}</bdi>
                      </Link>
                    ) : (
                      <bdi className="font-medium">{k.name}</bdi>
                    )}{" "}
                    · <bdi className="text-muted-foreground">{k.code}</bdi>
                  </TableCell>
                  <TableCell>
                    {state.stale ? UNKNOWN : <Badge variant={STATE_VARIANT[k.state]}>{s.state[k.state]}</Badge>}
                  </TableCell>
                  <TableCell>{k.state === "notTicked" ? UNKNOWN : money(k.amount)}</TableCell>
                  <TableCell>{k.state === "notTicked" ? UNKNOWN : money(k.paid)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </section>
    </>
  );
}
