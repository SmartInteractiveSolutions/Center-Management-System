"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { toast } from "sonner";
import { openSessionAction } from "@/app/[lang]/(admin)/admin/attendance/actions";
import { Button } from "@/components/ui/button";
import type { AttendanceStatus } from "@/db/schema";
import { localizePath } from "@/i18n/config";
import { formatDate, formatNumber } from "@/i18n/format";
import { formatError } from "@/i18n/format-error";
import { useI18n } from "@/i18n/I18nProvider";
import { interpolate } from "@/i18n/interpolate";
import type { GroupSessionRow } from "@/server/attendance/history";
import { dayOf, sessionPath, STATUS_CLASS } from "./StudentAttendanceTab";

// The group page's «الحصص» tab (spec 2026-12-14-attendance-design §5.3): the group's sessions,
// newest first, each with its counts and open/closed state; the day opens its register. And
// «خد الغياب», which opens (or continues) today's session and goes to the take screen.

const STATUSES: readonly AttendanceStatus[] = ["present", "late", "absent", "excused"];

export function GroupSessionsTab({ sessions }: { sessions: GroupSessionRow[] }) {
  const { t, locale } = useI18n();
  const a = t.attendance;
  const h = a.history;
  const n = (x: number) => formatNumber(x, locale);
  return (
    <section
      aria-labelledby="group-sessions"
      className="flex flex-col gap-3 rounded-xl bg-card p-4 ring-1 ring-foreground/10"
    >
      <h2 id="group-sessions" className="text-lg font-bold">
        {h.sessionsTitle}
      </h2>
      {sessions.length === 0 ? (
        <p className="text-sm text-muted-foreground">{h.sessionsEmpty}</p>
      ) : (
        <ol className="flex flex-col gap-2">
          {sessions.map((s) => {
            const day = formatDate(dayOf(s.date), locale);
            return (
              <li key={s.sessionId} className="flex flex-col gap-1.5 rounded-lg bg-muted/50 px-3 py-2 text-sm">
                <div className="flex flex-wrap items-center gap-2">
                  <Link
                    href={localizePath(locale, sessionPath(s.sessionId))}
                    aria-label={interpolate(h.openRegister, { date: day })}
                    className="me-auto font-medium underline-offset-4 hover:underline"
                  >
                    {day}
                  </Link>
                  <span
                    className={
                      s.closed
                        ? "rounded-md bg-muted px-2 py-0.5 text-xs text-muted-foreground"
                        : "rounded-md bg-primary/15 px-2 py-0.5 text-xs font-medium text-primary"
                    }
                  >
                    {s.closed ? h.closed : h.open}
                  </span>
                </div>
                <dl className="flex flex-wrap gap-1.5 text-xs">
                  {STATUSES.map((st) => (
                    <div key={st} className={`flex gap-1 rounded-md px-2 py-0.5 ${STATUS_CLASS[st]}`}>
                      <dt>{a.status[st]}</dt>
                      <dd className="font-bold tabular-nums">{n(s[st])}</dd>
                    </div>
                  ))}
                  {s.guests > 0 && (
                    <div className="flex gap-1 rounded-md bg-muted px-2 py-0.5">
                      <dt>{a.guests}</dt>
                      <dd className="font-bold tabular-nums">{n(s.guests)}</dd>
                    </div>
                  )}
                </dl>
              </li>
            );
          })}
        </ol>
      )}
    </section>
  );
}

/** «خد الغياب» (`attendance.add`, one branch): opens or continues today's session of the group. */
export function TakeAttendanceButton({ groupId }: { groupId: string }) {
  const { t, locale } = useI18n();
  const router = useRouter();
  const [busy, setBusy] = useState(false);

  const open = async () => {
    setBusy(true);
    try {
      const res = await openSessionAction(groupId);
      if (!res.ok) {
        toast.error(formatError(t.errors, locale, res.error));
        setBusy(false);
        return;
      }
      router.push(localizePath(locale, sessionPath(res.data.sessionId)));
    } catch {
      toast.error(formatError(t.errors, locale, { code: "unknown" }));
      setBusy(false);
    }
  };

  return (
    <Button type="button" disabled={busy} aria-busy={busy} onClick={() => void open()}>
      {t.groups.takeAttendance}
    </Button>
  );
}
