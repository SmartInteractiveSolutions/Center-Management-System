"use client";

import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { toast } from "sonner";
import { saveGradesAction } from "@/app/[lang]/(admin)/admin/exams/actions";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { formatNumber } from "@/i18n/format";
import { formatError } from "@/i18n/format-error";
import { useI18n } from "@/i18n/I18nProvider";
import { interpolate } from "@/i18n/interpolate";
import { scorePercent } from "@/lib/exams/score";
import { settledAction } from "@/lib/latest-request";
import type { GradeRow } from "@/server/exams/exams";
import { draftOf, pendingGrades, readDraft, type Draft, type Drafts, type Saved } from "./grade-drafts";

/**
 * The exam's students with a box for each score, made for the keyboard: Enter or ↓ goes to the
 * next student, ↑ back. Only changed rows are sent. Read-only without `canEdit`. On paper the
 * boxes print as plain numbers.
 */
export function GradeSheet({
  examId,
  maxScore,
  rows,
  canEdit,
}: {
  examId: string;
  maxScore: number;
  rows: GradeRow[];
  canEdit: boolean;
}) {
  const { t, locale } = useI18n();
  const e = t.exams.sheet;
  const [drafts, setDrafts] = useState<Drafts>({});
  const [saved, setSaved] = useState<Saved>({});
  const [saving, setSaving] = useState(false);
  const boxes = useRef<(HTMLInputElement | null)[]>([]);

  // Fresh rows from the server already hold what was saved here.
  const [shownRows, setShownRows] = useState(rows);
  if (rows !== shownRows) {
    setShownRows(rows);
    setSaved({});
  }

  const { entries, invalid } = pendingGrades(rows, saved, drafts, maxScore);
  const unsaved = entries.length + invalid.length > 0;

  // Leaving the page with typed scores asks first (the browser's own question).
  useEffect(() => {
    if (!unsaved) return;
    const ask = (ev: BeforeUnloadEvent) => ev.preventDefault();
    window.addEventListener("beforeunload", ask);
    return () => window.removeEventListener("beforeunload", ask);
  }, [unsaved]);

  const type = (id: string, d: Draft) => setDrafts((old) => ({ ...old, [id]: d }));

  const focusBox = (from: number, step: 1 | -1) => {
    for (let i = from + step; i >= 0 && i < rows.length; i += step) {
      const box = boxes.current[i];
      if (box && !box.disabled) {
        box.focus();
        box.select();
        return;
      }
    }
  };
  const onKeyDown = (ev: KeyboardEvent<HTMLInputElement>, i: number) => {
    const step = { Enter: 1, ArrowDown: 1, ArrowUp: -1 }[ev.key] as 1 | -1 | undefined;
    if (!step || ev.nativeEvent.isComposing) return;
    ev.preventDefault();
    focusBox(i, step);
  };

  const save = async () => {
    if (saving) return;
    if (invalid.length > 0) {
      boxes.current[rows.findIndex((r) => r.studentId === invalid[0])]?.focus();
      toast.error(interpolate(t.errors.scoreRange, { max: formatNumber(maxScore, locale) }));
      return;
    }
    const sent = drafts;
    setSaving(true);
    const res = await settledAction(() => saveGradesAction(examId, entries));
    setSaving(false);
    if (!res.ok) {
      // What was typed stays: saving again is safe.
      toast.error(formatError(t.errors, locale, res.error));
      return;
    }
    setSaved((old) => ({
      ...old,
      ...Object.fromEntries(entries.map(({ studentId, score, absent }) => [studentId, { score, absent }])),
    }));
    // A row typed again while saving stays a draft.
    setDrafts((now) => Object.fromEntries(Object.entries(now).filter(([id, d]) => sent[id] !== d)));
    toast.success(interpolate(e.savedToast, { count: formatNumber(res.data.changed, locale) }));
  };

  if (rows.length === 0) return <p className="rounded-xl bg-muted p-4 text-sm text-muted-foreground">{e.empty}</p>;

  return (
    <section aria-label={e.label} className="flex flex-col gap-3">
      {canEdit && <p className="text-sm text-muted-foreground print:hidden">{e.hint}</p>}
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead className="text-start">{e.student}</TableHead>
            <TableHead className="text-start">{interpolate(e.score, { max: formatNumber(maxScore, locale) })}</TableHead>
            <TableHead className="text-start">{e.absent}</TableHead>
            <TableHead className="text-start">{e.percent}</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map((r, i) => {
            const d = draftOf(r, saved, drafts);
            const now = readDraft(d, maxScore);
            const plain = d.absent ? e.absent : now?.score == null ? "–" : formatNumber(now.score, locale);
            return (
              <TableRow key={r.studentId}>
                <TableCell className="whitespace-normal">
                  <bdi className="font-medium">{r.name}</bdi> <bdi className="text-xs text-muted-foreground">{r.code}</bdi>
                </TableCell>
                <TableCell>
                  {canEdit ? (
                    <>
                      <Input
                        ref={(el) => {
                          boxes.current[i] = el;
                        }}
                        aria-label={interpolate(e.scoreOf, { name: r.name })}
                        aria-invalid={now === null || undefined}
                        dir="ltr"
                        inputMode="decimal"
                        enterKeyHint="next"
                        autoComplete="off"
                        className="w-20 text-center font-bold tabular-nums print:hidden"
                        value={d.absent ? "" : d.text}
                        disabled={d.absent}
                        onChange={(ev) => type(r.studentId, { text: ev.target.value, absent: false })}
                        onKeyDown={(ev) => onKeyDown(ev, i)}
                      />
                      <span className="hidden print:inline">{plain}</span>
                    </>
                  ) : (
                    <span className="font-bold tabular-nums">{plain}</span>
                  )}
                </TableCell>
                <TableCell>
                  {canEdit ? (
                    <>
                      <input
                        type="checkbox"
                        aria-label={interpolate(e.absentOf, { name: r.name })}
                        className="size-5 accent-primary print:hidden"
                        checked={d.absent}
                        onChange={(ev) => type(r.studentId, { text: "", absent: ev.target.checked })}
                      />
                      <span className="hidden print:inline">{d.absent ? e.absent : ""}</span>
                    </>
                  ) : d.absent ? (
                    e.absent
                  ) : null}
                </TableCell>
                <TableCell className="text-muted-foreground tabular-nums">
                  {now?.score == null ? "" : `${formatNumber(scorePercent(now.score, maxScore), locale)}%`}
                </TableCell>
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
      {canEdit && (
        <div className="sticky bottom-3 flex flex-wrap items-center gap-3 rounded-xl bg-card p-3 shadow-md ring-1 ring-foreground/10 print:hidden">
          <Button type="button" disabled={saving || !unsaved} aria-busy={saving} onClick={() => void save()}>
            {saving ? t.forms.saving : e.save}
          </Button>
          <p role="status" className="text-sm text-muted-foreground">
            {unsaved ? interpolate(e.unsaved, { count: formatNumber(entries.length + invalid.length, locale) }) : e.allSaved}
          </p>
        </div>
      )}
    </section>
  );
}
