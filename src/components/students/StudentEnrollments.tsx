"use client";

import { useActionState, useCallback, useEffect, useId, useState, useTransition } from "react";
import { PlusIcon } from "lucide-react";
import {
  endEnrollmentAction,
  enrollStudentAction,
  setEnrollmentFeeAction,
} from "@/app/[lang]/(admin)/admin/groups/[id]/roster-actions";
import { ConfirmDialog } from "@/components/forms/ConfirmDialog";
import { FormField, selectClass } from "@/components/forms/FormField";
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
import { fill } from "@/i18n/fill";
import { formatDate } from "@/i18n/format";
import { useI18n } from "@/i18n/I18nProvider";
import { interpolate } from "@/i18n/interpolate";
import type { ActionResult } from "@/lib/action-result";
import { groupDisplayName } from "@/lib/group-name";
import { formatMoneyPiasters } from "@/lib/money";
import type { EnrollmentRow } from "@/server/students/enrollments";
import type { BranchGroupOption } from "@/server/students/student-reads";

// The profile's «المجموعات» tab (spec §8.2): the open enrolments with their start date and any
// fee override, each with «غيّر المصاريف» and «إنهاء»; «+ مجموعة»; and the ended ones below.

/** A `YYYY-MM-DD` date (Cairo) as a Date at noon UTC, which is the same day in Cairo. */
const dayOf = (d: string) => new Date(`${d}T12:00:00Z`);

/** Piasters as the pounds a person would type back ("150.50", "200"); empty for none. */
const toPounds = (p: number | null) => (p === null ? "" : p % 100 === 0 ? String(p / 100) : (p / 100).toFixed(2));

/** The fee field: pounds, empty for the group's fee. */
function FeeField({
  id,
  groupFee,
  value,
  onChange,
  result,
}: {
  id: string;
  groupFee: number | null;
  value: string;
  onChange: (v: string) => void;
  result: ActionResult<unknown> | null;
}) {
  const { t, locale } = useI18n();
  const g = t.groups;
  return (
    <FormField
      id={id}
      name="monthlyFeeOverride"
      label={g.feeOverride}
      hint={groupFee === null ? undefined : interpolate(g.feeOverrideHint, { fee: formatMoneyPiasters(groupFee, locale) })}
      result={result}
    >
      {(aria) => (
        <Input
          id={id}
          name="monthlyFeeOverride"
          inputMode="decimal"
          maxLength={10}
          autoComplete="off"
          value={value}
          onChange={(e) => onChange(e.target.value)}
          {...aria}
        />
      )}
    </FormField>
  );
}

/** «+ مجموعة»: an active group of the branch the student isn't in, a start date and a fee. */
function EnrolForm({
  studentId,
  studentName,
  groups,
  onDone,
}: {
  studentId: string;
  studentName: string;
  groups: BranchGroupOption[];
  onDone: () => void;
}) {
  const { t, locale } = useI18n();
  const s = t.students;
  const g = t.groups;
  const uid = useId();
  const [state, formAction] = useActionState<ActionResult<{ id: string }> | null, FormData>((prev, form) => {
    const groupId = form.get("groupId");
    return enrollStudentAction(typeof groupId === "string" ? groupId : "", studentId, prev, form);
  }, null);
  useResultToast(state, g.enrolled);
  useEffect(() => {
    if (state?.ok) onDone();
  }, [state, onDone]);
  const [groupId, setGroupId] = useState("");
  const [startDate, setStartDate] = useState("");
  const [fee, setFee] = useState("");
  const picked = groups.find((o) => o.id === groupId);

  return (
    <>
      <DialogHeader>
        <DialogTitle>{s.addToGroupTitle}</DialogTitle>
        <DialogDescription>{fill(s.addToGroupDescription, { name: <bdi>{studentName}</bdi> })}</DialogDescription>
      </DialogHeader>
      {groups.length === 0 ? (
        <p className="text-sm text-muted-foreground">{s.noGroupsAvailable}</p>
      ) : (
        <form action={formAction} className="grid gap-4">
          <FormField id={`${uid}-group`} name="groupId" label={s.pickGroup} result={state}>
            {(aria) => (
              <select
                id={`${uid}-group`}
                name="groupId"
                required
                className={selectClass}
                value={groupId}
                onChange={(e) => setGroupId(e.target.value)}
                {...aria}
              >
                <option value="">{s.pickGroup}</option>
                {groups.map((o) => (
                  <option key={o.id} value={o.id}>
                    {groupDisplayName(o.group, locale)}
                  </option>
                ))}
              </select>
            )}
          </FormField>
          <FormField id={`${uid}-start`} name="startDate" label={g.startDate} hint={g.startDateHint} result={state}>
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
          <FeeField id={`${uid}-fee`} groupFee={picked?.monthlyFee ?? null} value={fee} onChange={setFee} result={state} />
          <DialogFooter>
            <DialogClose asChild>
              <Button type="button" variant="outline">
                {t.forms.cancel}
              </Button>
            </DialogClose>
            <SubmitButton>{g.enrol}</SubmitButton>
          </DialogFooter>
        </form>
      )}
    </>
  );
}

/** «غيّر المصاريف» for one open enrolment. */
export function FeeForm({ row, name, onDone }: { row: EnrollmentRow; name: string; onDone: () => void }) {
  const { t } = useI18n();
  const g = t.groups;
  const uid = useId();
  const [state, formAction] = useActionState<ActionResult | null, FormData>(
    (prev, form) => setEnrollmentFeeAction(row.id, prev, form),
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
        <DialogTitle>{g.changeFeeTitle}</DialogTitle>
        <DialogDescription>
          <bdi>{name}</bdi>
        </DialogDescription>
      </DialogHeader>
      <form action={formAction} className="grid gap-4">
        <FeeField id={`${uid}-fee`} groupFee={row.groupFee} value={fee} onChange={setFee} result={state} />
        <p className="text-xs text-muted-foreground">{g.changeFeeNote}</p>
        <DialogFooter>
          <DialogClose asChild>
            <Button type="button" variant="outline">
              {t.forms.cancel}
            </Button>
          </DialogClose>
          <SubmitButton>{g.save}</SubmitButton>
        </DialogFooter>
      </form>
    </>
  );
}

function RowActions({ row, name, studentName }: { row: EnrollmentRow; name: string; studentName: string }) {
  const { t } = useI18n();
  const g = t.groups;
  const [feeOpen, setFeeOpen] = useState(false);
  const closeFee = useCallback(() => setFeeOpen(false), []);
  const [result, setResult] = useState<ActionResult | null>(null);
  const [pending, start] = useTransition();
  useResultToast(result);
  return (
    <div className="flex flex-wrap gap-2">
      <Button variant="outline" size="sm" onClick={() => setFeeOpen(true)} aria-label={`${g.changeFee}: ${name}`}>
        {g.changeFee}
      </Button>
      <Dialog open={feeOpen} onOpenChange={setFeeOpen}>
        <DialogContent>{feeOpen && <FeeForm row={row} name={name} onDone={closeFee} />}</DialogContent>
      </Dialog>
      <ConfirmDialog
        title={g.endTitle}
        body={fill(g.endBody, { name: <bdi>{studentName}</bdi> })}
        confirmLabel={g.end}
        destructive
        onConfirm={() => start(async () => setResult(await endEnrollmentAction(row.id)))}
      >
        <Button variant="destructive" size="sm" disabled={pending} aria-label={`${g.end}: ${name}`}>
          {g.end}
        </Button>
      </ConfirmDialog>
    </div>
  );
}

/**
 * Every enrolment of the student. `canEdit` (students.edit) adds «+ مجموعة» (for an active,
 * not deleted student: `canEnrol`) and each open row's fee and «إنهاء». `groups` are the
 * student's branch's; only active ones the student isn't in are offered.
 */
export function StudentEnrollments({
  studentId,
  studentName,
  enrollments,
  groups,
  canEdit,
  canEnrol,
}: {
  studentId: string;
  studentName: string;
  enrollments: EnrollmentRow[];
  groups: BranchGroupOption[];
  canEdit: boolean;
  canEnrol: boolean;
}) {
  const { t, locale } = useI18n();
  const s = t.students;
  const g = t.groups;
  const headingId = useId();
  const [open, setOpen] = useState(false);
  // Remounts the popup's form on each opening, so it starts empty.
  const [n, setN] = useState(0);
  const close = useCallback(() => setOpen(false), []);
  const current = enrollments.filter((e) => e.endDate === null);
  const past = enrollments.filter((e) => e.endDate !== null);
  const inGroup = new Set(current.map((e) => e.groupId));
  const offered = groups.filter((o) => o.active && !inGroup.has(o.id));

  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-4 rounded-xl bg-card p-4 ring-1 ring-foreground/10">
      <div className="flex flex-wrap items-center gap-2">
        <h2 id={headingId} className="me-auto text-lg font-bold">
          {s.groupsTitle}
        </h2>
        {canEdit && canEnrol && (
          <Button
            onClick={() => {
              setN((k) => k + 1);
              setOpen(true);
            }}
          >
            <PlusIcon aria-hidden />
            {s.addToGroup}
          </Button>
        )}
      </div>
      {canEdit && !canEnrol && <p className="text-sm text-muted-foreground">{s.inactiveNoAdd}</p>}

      {current.length === 0 ? (
        <p className="text-sm text-muted-foreground">{s.noEnrollments}</p>
      ) : (
        <ul className="flex flex-col gap-2">
          {current.map((e) => {
            const name = groupDisplayName(e.group, locale);
            return (
              <li key={e.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-muted/50 px-3 py-2">
                <div className="min-w-0 text-sm">
                  <p className="font-bold">
                    <bdi>{name}</bdi>
                  </p>
                  <p className="flex flex-wrap gap-x-3 text-muted-foreground">
                    <span>{interpolate(g.since, { date: formatDate(dayOf(e.startDate), locale) })}</span>
                    <span>
                      {e.monthlyFeeOverride === null
                        ? interpolate(s.groupFee, { fee: formatMoneyPiasters(e.groupFee, locale) })
                        : interpolate(g.customFee, { fee: formatMoneyPiasters(e.monthlyFeeOverride, locale) })}
                    </span>
                  </p>
                </div>
                {canEdit && <RowActions row={e} name={name} studentName={studentName} />}
              </li>
            );
          })}
        </ul>
      )}

      {past.length > 0 && (
        <div className="flex flex-col gap-2">
          <h3 className="text-sm font-bold text-muted-foreground">{s.pastGroups}</h3>
          <ul className="flex flex-col gap-1 text-sm text-muted-foreground">
            {past.map((e) => (
              <li key={e.id} className="flex flex-wrap gap-x-3">
                <bdi>{groupDisplayName(e.group, locale)}</bdi>
                <span>
                  {interpolate(s.endedRange, {
                    from: formatDate(dayOf(e.startDate), locale),
                    to: formatDate(dayOf(e.endDate!), locale),
                  })}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}

      {canEdit && canEnrol && (
        <Dialog open={open} onOpenChange={setOpen}>
          <DialogContent>
            <EnrolForm key={n} studentId={studentId} studentName={studentName} groups={offered} onDone={close} />
          </DialogContent>
        </Dialog>
      )}
    </section>
  );
}
