"use client";

import { Fragment, useCallback, useState, type ReactNode } from "react";
import { PlusIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { formatDate, formatNumber } from "@/i18n/format";
import { useI18n } from "@/i18n/I18nProvider";
import { interpolate } from "@/i18n/interpolate";
import { localName } from "@/i18n/local-name";
import type { CardBatchRow, CardSummary } from "@/server/students/cards";
import { NewBatchDialog } from "./NewBatchDialog";
import { PrintFilesButton } from "./PrintFilesButton";

/** Fills `{name}` tokens with nodes, so user data can sit inside `<bdi>` within translated text. */
function fill(template: string, vars: Record<string, ReactNode>): ReactNode {
  return template.split(/(\{\w+\})/).map((part, i) => {
    const name = /^\{(\w+)\}$/.exec(part)?.[1];
    return <Fragment key={i}>{name !== undefined && Object.hasOwn(vars, name) ? vars[name] : part}</Fragment>;
  });
}

/**
 * «الكروت»: the scope's blank-card total, its batches with their counts, and «دفعة جديدة»
 * when one branch is chosen (with "All branches" the list is read-only). Each batch has
 * «نزّل ملفات الطباعة» and a proof; the files are built here in the browser.
 */
export function CardBatchesManager({
  batches,
  summary,
  canCreate,
}: {
  batches: CardBatchRow[];
  summary: CardSummary;
  canCreate: boolean;
}) {
  const { t, locale } = useI18n();
  const s = t.cards;
  const [open, setOpen] = useState(false);
  // Remounts the form on each opening, so it starts empty.
  const [n, setN] = useState(0);
  const openDialog = () => {
    setN((k) => k + 1);
    setOpen(true);
  };
  const closeDialog = useCallback(() => setOpen(false), []);
  const num = (value: number) => formatNumber(value, locale);

  return (
    <section aria-labelledby="cards-heading" className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 id="cards-heading" className="text-2xl font-black">
            {s.title}
          </h1>
          <p className="mt-1 text-sm text-muted-foreground">{s.intro}</p>
        </div>
        {canCreate && (
          <Button onClick={openDialog}>
            <PlusIcon aria-hidden />
            {s.add}
          </Button>
        )}
      </div>

      {!canCreate && <p className="rounded-xl bg-muted p-4 text-sm text-muted-foreground">{s.chooseBranch}</p>}

      <div className="rounded-xl bg-card p-4 ring-1 ring-foreground/10">
        <p className="text-lg font-bold">{interpolate(s.summaryBlank, { count: num(summary.blank) })}</p>
        <p className="mt-1 flex flex-wrap gap-x-3 text-sm text-muted-foreground">
          <span>{interpolate(s.summaryActive, { count: num(summary.active) })}</span>
          <span>{interpolate(s.summaryRetired, { count: num(summary.retired) })}</span>
        </p>
      </div>

      {batches.length === 0 ? (
        <p className="text-sm text-muted-foreground">{s.empty}</p>
      ) : (
        <ul className="grid gap-3">
          {batches.map((batch) => {
            const created = formatDate(batch.createdAt, locale);
            return (
              <li
                key={batch.id}
                className="flex flex-wrap items-center justify-between gap-3 rounded-xl bg-card p-4 ring-1 ring-foreground/10"
              >
                <div className="min-w-0">
                  <p className="font-bold">
                    {fill(s.range, { first: <bdi>{batch.firstCode}</bdi>, last: <bdi>{batch.lastCode}</bdi> })}
                  </p>
                  {batch.note && (
                    <p className="text-sm">
                      <bdi>{batch.note}</bdi>
                    </p>
                  )}
                  {!canCreate && (
                    <p className="text-sm text-muted-foreground">
                      {fill(s.branchValue, {
                        branch: <bdi>{localName({ name: batch.centerName, nameEn: batch.centerNameEn }, locale)}</bdi>,
                      })}
                    </p>
                  )}
                  <p className="mt-1 flex flex-wrap gap-x-3 text-sm text-muted-foreground">
                    <span>{interpolate(s.cardsCount, { count: num(batch.count) })}</span>
                    <span>
                      {interpolate(s.counts, {
                        blank: num(batch.blank),
                        active: num(batch.active),
                        retired: num(batch.retired),
                      })}
                    </span>
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {batch.createdByName
                      ? fill(s.createdBy, { date: created, name: <bdi>{batch.createdByName}</bdi> })
                      : interpolate(s.createdOn, { date: created })}
                  </p>
                </div>
                <div className="flex flex-wrap items-start gap-2">
                  <PrintFilesButton
                    batchId={batch.id}
                    mode="proof"
                    firstCode={batch.firstCode}
                    lastCode={batch.lastCode}
                  />
                  <PrintFilesButton
                    batchId={batch.id}
                    mode="batch"
                    firstCode={batch.firstCode}
                    lastCode={batch.lastCode}
                  />
                </div>
              </li>
            );
          })}
        </ul>
      )}

      {canCreate && (
        <Dialog open={open} onOpenChange={(next) => !next && closeDialog()}>
          <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-lg">
            <NewBatchDialog key={n} onDone={closeDialog} />
          </DialogContent>
        </Dialog>
      )}
    </section>
  );
}
