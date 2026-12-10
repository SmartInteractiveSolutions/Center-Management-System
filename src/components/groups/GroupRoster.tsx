"use client";

import { Fragment, useActionState, useCallback, useEffect, useId, useState, useTransition, type ReactNode } from "react";
import { UserPlusIcon } from "lucide-react";
import { toast } from "sonner";
import {
  enrolCandidatesAction,
  endEnrollmentAction,
  enrollStudentAction,
  setEnrollmentFeeAction,
} from "@/app/[lang]/(admin)/admin/groups/[id]/roster-actions";
import { ConfirmDialog } from "@/components/forms/ConfirmDialog";
import { FormField } from "@/components/forms/FormField";
import { SubmitButton } from "@/components/forms/SubmitButton";
import { useResultToast } from "@/components/forms/useResultToast";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { formatDate } from "@/i18n/format";
import { formatError } from "@/i18n/format-error";
import { useI18n } from "@/i18n/I18nProvider";
import { interpolate } from "@/i18n/interpolate";
import { localName } from "@/i18n/local-name";
import type { ActionResult } from "@/lib/action-result";
import { formatMoneyPiasters } from "@/lib/money";
import type { Occupancy, RosterRow } from "@/server/students/enrollments";
import type { EnrolCandidate } from "@/server/students/student-reads";
import { CapacityBadge } from "./CapacityBadge";

/** Fills `{name}` tokens with nodes, so user data can sit inside `<bdi>` within translated text. */
function fill(template: string, vars: Record<string, ReactNode>): ReactNode {
  return template.split(/(\{\w+\})/).map((part, i) => {
    const name = /^\{(\w+)\}$/.exec(part)?.[1];
    return <Fragment key={i}>{name !== undefined && Object.hasOwn(vars, name) ? vars[name] : part}</Fragment>;
  });
}

/** A `YYYY-MM-DD` date (Cairo) as a Date at noon UTC, which is the same day in Cairo. */
const dayOf = (d: string) => new Date(`${d}T12:00:00Z`);

/** Piasters as the pounds a person would type back ("150.50", "200"); empty for none. */
const toPounds = (p: number | null) => (p === null ? "" : p % 100 === 0 ? String(p / 100) : (p / 100).toFixed(2));

/**
 * The «ضيف طالب» finder: an ID or a name, typed. This is the seam for `ScanField` (Task 7),
 * which adds the card scanner; the dialog only needs `onFind(q)`.
 */
function StudentFinder({ onFind, pending }: { onFind: (q: string) => void; pending: boolean }) {
  const { t } = useI18n();
  const s = t.groups;
  const uid = useId();
  const [q, setQ] = useState("");
  return (
    <form
      role="search"
      className="flex items-end gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        if (q.trim()) onFind(q.trim());
      }}
    >
      <div className="flex min-w-0 flex-1 flex-col gap-1.5">
        <Label htmlFor={`${uid}-q`}>{s.studentSearch}</Label>
        <Input
          id={`${uid}-q`}
          value={q}
          onChange={(e) => setQ(e.target.value)}
          maxLength={80}
          dir="auto"
          autoComplete="off"
          autoFocus
        />
      </div>
      <Button type="submit" variant="outline" disabled={pending} aria-busy={pending}>
        {pending ? s.searching : s.searchButton}
      </Button>
    </form>
  );
}

/** The picked student's start date and fee override, then «ضيفه للمجموعة». */
function EnrolForm({
  groupId,
  groupFee,
  student,
  onBack,
  onDone,
}: {
  groupId: string;
  groupFee: number;
  student: EnrolCandidate;
  onBack: () => void;
  onDone: () => void;
}) {
  const { t, locale } = useI18n();
  const s = t.groups;
  const uid = useId();
  const [state, formAction] = useActionState<ActionResult<{ id: string }> | null, FormData>(
    (prev, form) => enrollStudentAction(groupId, student.id, prev, form),
    null,
  );
  useResultToast(state, s.enrolled);
  useEffect(() => {
    if (state?.ok) onDone();
  }, [state, onDone]);
  // Controlled, so a failed save keeps what was typed.
  const [startDate, setStartDate] = useState("");
  const [fee, setFee] = useState("");

  return (
    <form action={formAction} className="grid gap-4">
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-muted/50 px-3 py-2">
        <p className="min-w-0 text-sm">
          <span className="font-bold">
            <bdi>{student.fullName}</bdi>
          </span>{" "}
          · <bdi>{student.code}</bdi>
        </p>
        <Button type="button" variant="ghost" size="sm" onClick={onBack}>
          {s.pickAnother}
        </Button>
      </div>
      <FormField id={`${uid}-start`} name="startDate" label={s.startDate} hint={s.startDateHint} result={state}>
        {(aria) => (
          <Input
            id={`${uid}-start`}
            name="startDate"
            type="date"
            dir="ltr"
            className="text-start"
            value={startDate}
            onChange={(e) => setStartDate(e.target.value)}
            {...aria}
          />
        )}
      </FormField>
      <FormField
        id={`${uid}-fee`}
        name="monthlyFeeOverride"
        label={s.feeOverride}
        hint={interpolate(s.feeOverrideHint, { fee: formatMoneyPiasters(groupFee, locale) })}
        result={state}
      >
        {(aria) => (
          <Input
            id={`${uid}-fee`}
            name="monthlyFeeOverride"
            inputMode="decimal"
            maxLength={10}
            autoComplete="off"
            value={fee}
            onChange={(e) => setFee(e.target.value)}
            {...aria}
          />
        )}
      </FormField>
      <DialogFooter>
        <DialogClose asChild>
          <Button type="button" variant="outline">
            {t.forms.cancel}
          </Button>
        </DialogClose>
        <SubmitButton>{s.enrol}</SubmitButton>
      </DialogFooter>
    </form>
  );
}

/** The body of the «ضيف طالب» popup: find a student, pick one, then enrol them. */
function AddStudentDialog({ groupId, groupFee, onDone }: { groupId: string; groupFee: number; onDone: () => void }) {
  const { t, locale } = useI18n();
  const s = t.groups;
  const [results, setResults] = useState<EnrolCandidate[] | null>(null);
  const [picked, setPicked] = useState<EnrolCandidate | null>(null);
  const [pending, start] = useTransition();
  const find = (q: string) =>
    start(async () => {
      const res = await enrolCandidatesAction(groupId, q);
      if (res.ok) setResults(res.data);
      else toast.error(formatError(t.errors, locale, res.error));
    });

  return (
    <>
      <DialogHeader>
        <DialogTitle>{s.addStudentTitle}</DialogTitle>
        <DialogDescription>{s.addStudentDescription}</DialogDescription>
      </DialogHeader>
      {picked ? (
        <EnrolForm groupId={groupId} groupFee={groupFee} student={picked} onBack={() => setPicked(null)} onDone={onDone} />
      ) : (
        <div className="grid gap-3">
          <StudentFinder onFind={find} pending={pending} />
          {results !== null &&
            (results.length === 0 ? (
              <p role="status" className="text-sm text-muted-foreground">
                {s.noMatches}
              </p>
            ) : (
              <ul className="flex max-h-72 flex-col gap-1.5 overflow-y-auto">
                {results.map((c) => (
                  <li key={c.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-muted/50 px-3 py-2">
                    <div className="min-w-0 text-sm">
                      <p className="font-bold">
                        <bdi>{c.fullName}</bdi>
                      </p>
                      <p className="text-muted-foreground">
                        <bdi>{c.code}</bdi> · <bdi>{localName({ name: c.levelName, nameEn: c.levelNameEn }, locale)}</bdi>
                      </p>
                    </div>
                    {c.enrolled ? (
                      <span className="text-sm text-muted-foreground">{s.alreadyInGroup}</span>
                    ) : (
                      <Button type="button" size="sm" onClick={() => setPicked(c)} aria-label={`${s.pick}: ${c.fullName}`}>
                        {s.pick}
                      </Button>
                    )}
                  </li>
                ))}
              </ul>
            ))}
        </div>
      )}
    </>
  );
}

/** The «غيّر المصاريف» popup body for one enrolment: pounds, empty for the group's fee. */
function FeeForm({
  row,
  groupFee,
  onDone,
}: {
  row: RosterRow;
  groupFee: number;
  onDone: () => void;
}) {
  const { t, locale } = useI18n();
  const s = t.groups;
  const uid = useId();
  const [state, formAction] = useActionState<ActionResult | null, FormData>(
    (prev, form) => setEnrollmentFeeAction(row.enrollmentId, prev, form),
    null,
  );
  useResultToast(state);
  useEffect(() => {
    if (state?.ok) onDone();
  }, [state, onDone]);
  const [fee, setFee] = useState(toPounds(row.monthlyFeeOverride));

  return (
    <>
      <DialogHeader>
        <DialogTitle>{s.changeFeeTitle}</DialogTitle>
        <DialogDescription>
          <bdi>{row.fullName}</bdi> · <bdi>{row.code}</bdi>
        </DialogDescription>
      </DialogHeader>
      <form action={formAction} className="grid gap-4">
        <FormField
          id={`${uid}-fee`}
          name="monthlyFeeOverride"
          label={s.feeOverride}
          hint={interpolate(s.feeOverrideHint, { fee: formatMoneyPiasters(groupFee, locale) })}
          result={state}
        >
          {(aria) => (
            <Input
              id={`${uid}-fee`}
              name="monthlyFeeOverride"
              inputMode="decimal"
              maxLength={10}
              autoComplete="off"
              value={fee}
              onChange={(e) => setFee(e.target.value)}
              {...aria}
            />
          )}
        </FormField>
        <DialogFooter>
          <DialogClose asChild>
            <Button type="button" variant="outline">
              {t.forms.cancel}
            </Button>
          </DialogClose>
          <SubmitButton>{s.save}</SubmitButton>
        </DialogFooter>
      </form>
    </>
  );
}

/** One roster row's «غيّر المصاريف» and «إنهاء». */
function RowActions({ row, groupFee }: { row: RosterRow; groupFee: number }) {
  const { t } = useI18n();
  const s = t.groups;
  const [feeOpen, setFeeOpen] = useState(false);
  const closeFee = useCallback(() => setFeeOpen(false), []);
  const [result, setResult] = useState<ActionResult | null>(null);
  const [pending, start] = useTransition();
  useResultToast(result);

  return (
    <div className="flex flex-wrap gap-2">
      <Button
        variant="outline"
        size="sm"
        onClick={() => setFeeOpen(true)}
        aria-label={`${s.changeFee}: ${row.fullName}`}
      >
        {s.changeFee}
      </Button>
      <Dialog open={feeOpen} onOpenChange={setFeeOpen}>
        <DialogContent>{feeOpen && <FeeForm row={row} groupFee={groupFee} onDone={closeFee} />}</DialogContent>
      </Dialog>
      <ConfirmDialog
        title={s.endTitle}
        body={fill(s.endBody, { name: <bdi>{row.fullName}</bdi> })}
        confirmLabel={s.end}
        destructive
        onConfirm={() => start(async () => setResult(await endEnrollmentAction(row.enrollmentId)))}
      >
        <Button variant="destructive" size="sm" disabled={pending} aria-label={`${s.end}: ${row.fullName}`}>
          {s.end}
        </Button>
      </ConfirmDialog>
    </div>
  );
}

/**
 * A group's «الطلاب» tab: its students now (ID, name, parent phone, start date, any fee
 * override) and how full the room is («32/30» is a warning). `canEdit` (students.edit)
 * adds «ضيف طالب» on an active group, and each row's fee and «إنهاء».
 */
export function GroupRoster({
  groupId,
  groupFee,
  groupActive,
  rows,
  occupancy,
  canEdit,
}: {
  groupId: string;
  groupFee: number;
  groupActive: boolean;
  rows: RosterRow[];
  occupancy: Occupancy;
  canEdit: boolean;
}) {
  const { t, locale } = useI18n();
  const s = t.groups;
  const [open, setOpen] = useState(false);
  // Remounts the popup's content on each opening, so it starts empty.
  const [n, setN] = useState(0);
  const openDialog = () => {
    setN((k) => k + 1);
    setOpen(true);
  };
  const closeDialog = useCallback(() => setOpen(false), []);

  return (
    <section aria-labelledby="roster-heading" className="flex flex-col gap-4 rounded-xl bg-card p-4 ring-1 ring-foreground/10">
      <div className="flex flex-wrap items-center gap-2">
        <h2 id="roster-heading" className="text-lg font-bold">
          {s.rosterTitle}
        </h2>
        <CapacityBadge enrolled={occupancy.enrolled} capacity={occupancy.capacity} locale={locale} t={s} />
        {canEdit && groupActive && (
          <Button className="ms-auto" onClick={openDialog}>
            <UserPlusIcon aria-hidden />
            {s.addStudent}
          </Button>
        )}
      </div>
      {canEdit && !groupActive && <p className="text-sm text-muted-foreground">{s.stoppedNoAdd}</p>}

      {rows.length === 0 ? (
        <p className="text-sm text-muted-foreground">{s.rosterEmpty}</p>
      ) : (
        <ul className="flex flex-col gap-2">
          {rows.map((r) => (
            <li
              key={r.enrollmentId}
              className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-muted/50 px-3 py-2"
            >
              <div className="min-w-0 text-sm">
                <p>
                  <span className="font-bold">
                    <bdi>{r.fullName}</bdi>
                  </span>{" "}
                  · <span className="sr-only">{s.studentId} </span>
                  <bdi>{r.code}</bdi>
                </p>
                <p className="flex flex-wrap gap-x-3 text-muted-foreground">
                  <span>
                    {s.parentPhone}: <bdi>{r.parentPhone}</bdi>
                  </span>
                  <span>{interpolate(s.since, { date: formatDate(dayOf(r.startDate), locale) })}</span>
                  {r.monthlyFeeOverride !== null && (
                    <span>{interpolate(s.customFee, { fee: formatMoneyPiasters(r.monthlyFeeOverride, locale) })}</span>
                  )}
                </p>
              </div>
              {canEdit && <RowActions row={r} groupFee={groupFee} />}
            </li>
          ))}
        </ul>
      )}

      {canEdit && groupActive && (
        <Dialog open={open} onOpenChange={setOpen}>
          <DialogContent>
            <AddStudentDialog key={n} groupId={groupId} groupFee={groupFee} onDone={closeDialog} />
          </DialogContent>
        </Dialog>
      )}
    </section>
  );
}
