"use client";

import { useState, useTransition } from "react";
import { setGroupActiveAction } from "@/app/[lang]/(admin)/admin/groups/actions";
import { useResultToast } from "@/components/forms/useResultToast";
import { Button } from "@/components/ui/button";
import { useI18n } from "@/i18n/I18nProvider";
import type { ActionResult } from "@/lib/action-result";

/** Deactivates an active group, or reactivates an inactive one (which re-checks the room). */
export function GroupStatusButton({ groupId, active }: { groupId: string; active: boolean }) {
  const { t } = useI18n();
  const [result, setResult] = useState<ActionResult | null>(null);
  const [pending, start] = useTransition();
  useResultToast(result);
  return (
    <Button
      variant="outline"
      disabled={pending}
      onClick={() => start(async () => setResult(await setGroupActiveAction(groupId, !active)))}
    >
      {active ? t.groups.deactivate : t.groups.activate}
    </Button>
  );
}
