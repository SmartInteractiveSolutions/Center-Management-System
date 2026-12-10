"use client";

import { useId, useState, useTransition } from "react";
import { CreditCardIcon, TriangleAlertIcon } from "lucide-react";
import { toast } from "sonner";
import {
  assignNewCardAction,
  getStudentCardPrintDataAction,
  lookupNewCardAction,
  reprintRecordedAction,
} from "@/app/[lang]/(admin)/admin/students/[id]/actions";
import { PrintSingleCardButton } from "@/components/cards/PrintFilesButton";
import { ScanField } from "@/components/scan/ScanField";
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
import { fill } from "@/i18n/fill";
import { formatDate } from "@/i18n/format";
import { formatError } from "@/i18n/format-error";
import { useI18n } from "@/i18n/I18nProvider";
import { interpolate, isolate } from "@/i18n/interpolate";
import type { ErrorPayload } from "@/lib/errors";
import { createLatest, settledAction } from "@/lib/latest-request";
import type { CardLookup } from "@/server/students/cards";
import type { LoginSummary } from "@/server/students/parents";
import type { StudentCardRow } from "@/server/students/student-reads";
import { LinkedLogin } from "./LinkedLogin";
import { LookupMessage } from "./NewStudentDialog";

// The profile's «الكارت والدخول» tab (spec §6 "Lost card", §7): the current card and any
// cancelled ones; «اطبع كارت تاني» (the same ID again) and «اربط كارت جديد» (a blank card
// replaces a lost one); then the student's and the parent's logins.

/**
 * «اربط كارت جديد»: scan (or type) a card, see what it is in the student's own branch (the
 * registration popup's messages), and confirm only a blank one. The server has the last word
 * (blank, this branch, not in use) and does it all in one go.
 */
function NewCardForm({
  studentId,
  studentName,
  studentCode,
  currentCode,
  onDone,
}: {
  studentId: string;
  studentName: string;
  studentCode: string;
  currentCode: string | null;
  onDone: () => void;
}) {
  const { t, locale } = useI18n();
  const s = t.students;
  const [lookup, setLookup] = useState<CardLookup | null>(null);
  const [error, setError] = useState<ErrorPayload | null>(null);
  const [looking, startLookup] = useTransition();
  const [pending, start] = useTransition();
  // Two scans in a row: only the newer answer counts, however the replies arrive.
  const [latest] = useState(createLatest);

  const onCode = (raw: string) =>
    startLookup(async () => {
      setError(null);
      setLookup(null);
      const { current, value: res } = await latest(() => settledAction(() => lookupNewCardAction(studentId, raw)));
      if (!current) return;
      if (res.ok) setLookup(res.data);
      else setError(res.error);
    });
  const link = (code: string) =>
    start(async () => {
      const res = await assignNewCardAction(studentId, code);
      if (res.ok) {
        toast.success(interpolate(s.newCardDone, { code: isolate(res.data.to) }));
        onDone();
      } else {
        setError(res.error);
      }
    });

  const code = lookup?.kind === "blank" ? lookup.code : null;
  return (
    <div className="grid gap-4">
      <ScanField
        onCode={onCode}
        label={s.newCardLabel}
        hint={s.cardHint}
        autoFocus
        pending={looking || pending}
        dir="ltr"
      />
      {lookup && <LookupMessage lookup={lookup} />}
      {code && (
        <p role="status" className="rounded-lg bg-muted px-3 py-2 text-sm">
          {currentCode
            ? fill(s.newCardConfirm, {
                code: <bdi className="font-bold">{code}</bdi>,
                name: <bdi>{studentName}</bdi>,
                old: <bdi>{currentCode}</bdi>,
              })
            : fill(s.newCardConfirmNoOld, { code: <bdi className="font-bold">{code}</bdi>, name: <bdi>{studentName}</bdi> })}
        </p>
      )}
      {error && (
        <p role="alert" className="flex gap-2 text-sm text-destructive">
          <TriangleAlertIcon aria-hidden className="mt-0.5 size-4 shrink-0" />
          {formatError(t.errors, locale, error)}
        </p>
      )}
      <p className="text-xs text-muted-foreground">{fill(s.newCardDescription, { code: <bdi>{studentCode}</bdi> })}</p>
      <DialogFooter>
        <DialogClose asChild>
          <Button type="button" variant="outline">
            {t.forms.cancel}
          </Button>
        </DialogClose>
        <Button type="button" disabled={!code || looking || pending} onClick={() => code && link(code)}>
          {s.newCardLink}
        </Button>
      </DialogFooter>
    </div>
  );
}

function NewCardButton(props: { studentId: string; studentName: string; studentCode: string; currentCode: string | null }) {
  const { t } = useI18n();
  const s = t.students;
  const [open, setOpen] = useState(false);
  // Remounts the form on each opening, so it starts empty.
  const [n, setN] = useState(0);
  return (
    <>
      <Button
        variant="outline"
        size="sm"
        onClick={() => {
          setN((k) => k + 1);
          setOpen(true);
        }}
      >
        <CreditCardIcon aria-hidden />
        {s.newCard}
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{s.newCard}</DialogTitle>
            <DialogDescription className="sr-only">{s.newCardLabel}</DialogDescription>
          </DialogHeader>
          <NewCardForm key={n} {...props} onDone={() => setOpen(false)} />
        </DialogContent>
      </Dialog>
    </>
  );
}

export function CardsAndLogins({
  student,
  cards,
  login,
  parentLogin,
  parentId,
  canEdit,
  canEditParent,
}: {
  student: { id: string; code: string; fullName: string; deleted: boolean };
  /** Every card the student has held, oldest first. */
  cards: StudentCardRow[];
  login: LoginSummary | null;
  parentLogin: LoginSummary | null;
  parentId: string;
  /** students.edit: reprint, a new card, the student's login. */
  canEdit: boolean;
  /** parents.edit: the parent's login. */
  canEditParent: boolean;
}) {
  const { t, locale } = useI18n();
  const s = t.students;
  const cardHeading = useId();
  const loginHeading = useId();
  const current = cards.find((c) => c.status === "active") ?? null;
  const retired = cards.filter((c) => c.status === "retired").reverse();
  const cardActions = canEdit && !student.deleted;

  return (
    <>
      <section aria-labelledby={cardHeading} className="flex flex-col gap-4 rounded-xl bg-card p-4 ring-1 ring-foreground/10">
        <h2 id={cardHeading} className="text-lg font-bold">
          {s.cardTitle}
        </h2>
        <div className="flex flex-wrap items-start gap-4">
          <div className="me-auto flex flex-col gap-1 text-sm">
            {current ? (
              <>
                <p>
                  <span className="text-muted-foreground">{s.currentCard}: </span>
                  <bdi className="text-base font-black text-brand-800 dark:text-brand-300">{current.code}</bdi>
                </p>
                {current.assignedAt && (
                  <p className="text-muted-foreground">
                    {interpolate(s.cardSince, { date: formatDate(current.assignedAt, locale) })}
                  </p>
                )}
              </>
            ) : (
              <p className="text-muted-foreground">{s.noCard}</p>
            )}
          </div>
          {cardActions && (
            <div className="flex flex-col items-end gap-2">
              {current && (
                <PrintSingleCardButton
                  code={current.code}
                  load={() => getStudentCardPrintDataAction(student.id)}
                  onPrinted={async () => {
                    const res = await settledAction(() => reprintRecordedAction(student.id));
                    if (!res.ok) toast.error(t.cards.reprintNotRecorded);
                  }}
                />
              )}
              <NewCardButton
                studentId={student.id}
                studentName={student.fullName}
                studentCode={student.code}
                currentCode={current?.code ?? null}
              />
            </div>
          )}
        </div>

        <div className="flex flex-col gap-1">
          <h3 className="text-sm font-bold text-muted-foreground">{s.retiredCards}</h3>
          {retired.length === 0 ? (
            <p className="text-sm text-muted-foreground">{s.noRetired}</p>
          ) : (
            <ul className="flex flex-col gap-1 text-sm">
              {retired.map((c) => {
                const date = c.retiredAt ? formatDate(c.retiredAt, locale) : "";
                return (
                  <li key={c.code} className="flex flex-wrap gap-x-3">
                    <bdi className="font-bold">{c.code}</bdi>
                    <span className="text-muted-foreground">
                      {interpolate(c.retiredReason === "lost" ? s.retiredLostOn : s.retiredTermOn, { date })}
                    </span>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </section>

      <section aria-labelledby={loginHeading} className="flex flex-col gap-3 rounded-xl bg-card p-4 ring-1 ring-foreground/10">
        <h2 id={loginHeading} className="text-lg font-bold">
          {s.loginsTitle}
        </h2>
        <LinkedLogin kind="student" id={student.id} login={login} canManage={canEdit} />
        <LinkedLogin kind="parent" id={parentId} login={parentLogin} canManage={canEditParent} />
      </section>
    </>
  );
}
