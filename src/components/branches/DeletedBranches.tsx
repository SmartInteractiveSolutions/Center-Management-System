"use client";

import { useState, useTransition } from "react";
import { restoreBranchAction } from "@/app/[lang]/(admin)/admin/branches/actions";
import { useResultToast } from "@/components/forms/useResultToast";
import { Button } from "@/components/ui/button";
import { formatDate } from "@/i18n/format";
import { useI18n } from "@/i18n/I18nProvider";
import { interpolate } from "@/i18n/interpolate";
import { localName } from "@/i18n/local-name";
import type { ActionResult } from "@/lib/action-result";
import type { DeletedBranch } from "@/server/branches/deletion";

/** Branches inside their 7-day undo window, each with the day it is erased for good. */
export function DeletedBranches({ deleted }: { deleted: DeletedBranch[] }) {
  const { t, locale } = useI18n();
  const [result, setResult] = useState<ActionResult | null>(null);
  const [pending, start] = useTransition();
  useResultToast(result);
  if (deleted.length === 0) return null;

  return (
    <section aria-labelledby="deleted-branches" className="grid gap-3">
      <h2 id="deleted-branches" className="text-lg font-bold">
        {t.branches.recentlyDeleted}
      </h2>
      <ul className="grid gap-2">
        {deleted.map((d) => (
          <li
            key={d.id}
            className="flex flex-wrap items-center justify-between gap-3 rounded-xl bg-card p-3 ring-1 ring-foreground/10"
          >
            <div className="min-w-0">
              <p className="font-medium">{localName(d, locale)}</p>
              <p className="text-sm text-muted-foreground">
                {interpolate(t.branches.erasedOn, { date: formatDate(d.purgeAfter, locale) })}
              </p>
            </div>
            <Button
              variant="outline"
              size="sm"
              disabled={pending}
              onClick={() => start(async () => setResult(await restoreBranchAction(d.id)))}
            >
              {t.branches.undo}
            </Button>
          </li>
        ))}
      </ul>
    </section>
  );
}
