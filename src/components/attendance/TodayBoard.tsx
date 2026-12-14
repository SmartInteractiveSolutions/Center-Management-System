"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { toast } from "sonner";
import { openSessionAction } from "@/app/[lang]/(admin)/admin/attendance/actions";
import { Button } from "@/components/ui/button";
import { localizePath } from "@/i18n/config";
import { formatNumber, formatTime } from "@/i18n/format";
import { formatError } from "@/i18n/format-error";
import { useI18n } from "@/i18n/I18nProvider";
import { interpolate } from "@/i18n/interpolate";
import { localName } from "@/i18n/local-name";
import type { BoardGroup, TodayBoard as TodayBoardData } from "@/server/attendance/board";

// The attendance home (spec 2026-12-14-attendance-design §5.3): the group on now at the top,
// today's groups by start time, and the rest folded under «مجموعات تانية» for make-up classes.
// «ابدأ الحصة» / «كمّل الحصة» open (or continue) today's session and go to the take screen.

const sessionPath = (id: string) => `/admin/attendance/${id}`;

function GroupCard({
  g,
  canAdd,
  highlight,
  opening,
  onOpen,
}: {
  g: BoardGroup;
  canAdd: boolean;
  highlight: boolean;
  opening: string | null;
  onOpen: (groupId: string) => void;
}) {
  const { t, locale } = useI18n();
  const a = t.attendance;
  const n = (x: number) => formatNumber(x, locale);
  const s = g.session;

  const state = !s
    ? a.notStarted
    : s.closed
      ? interpolate(a.stateClosed, { present: n(s.present), absent: n(s.absent) })
      : interpolate(a.stateOpen, { present: n(s.present), roster: n(s.roster) });

  return (
    <li
      className={
        highlight
          ? "flex flex-wrap items-center gap-3 rounded-xl bg-primary/10 p-4 ring-2 ring-primary/50"
          : "flex flex-wrap items-center gap-3 rounded-xl bg-card p-4 ring-1 ring-foreground/10"
      }
    >
      <div className="me-auto flex min-w-0 flex-col gap-0.5">
        <span className="font-bold">
          <bdi>{localName(g.level, locale)}</bdi>
          {" – "}
          <bdi>{localName(g.subject, locale)}</bdi>
          {" – "}
          <bdi>{localName(g.teacher, locale)}</bdi>
        </span>
        <span className="text-sm text-muted-foreground">
          <bdi dir="ltr">
            {formatTime(g.startTime, locale)} – {formatTime(g.endTime, locale)}
          </bdi>
          {" · "}
          {a.room} <bdi>{g.roomName}</bdi>
          {g.pausedThisMonth && (
            <>
              {" · "}
              <span className="font-medium text-amber-700 dark:text-amber-300">{a.paused}</span>
            </>
          )}
        </span>
        <span className="text-sm">{state}</span>
      </div>
      {canAdd && (!s || !s.closed) ? (
        <Button type="button" disabled={opening !== null} aria-busy={opening === g.groupId} onClick={() => onOpen(g.groupId)}>
          {s ? a.continue : a.start}
        </Button>
      ) : s ? (
        <Link
          href={localizePath(locale, sessionPath(s.id))}
          className="text-sm font-medium underline underline-offset-4"
        >
          {a.view}
        </Link>
      ) : null}
    </li>
  );
}

/** The branch's attendance home. `canAdd`: the viewer holds `attendance.add` (else read-only). */
export function TodayBoard({ board, canAdd }: { board: TodayBoardData; canAdd: boolean }) {
  const { t, locale } = useI18n();
  const a = t.attendance;
  const router = useRouter();
  const [opening, setOpening] = useState<string | null>(null);

  const open = async (groupId: string) => {
    setOpening(groupId);
    try {
      const res = await openSessionAction(groupId);
      if (!res.ok) {
        toast.error(formatError(t.errors, locale, res.error));
        setOpening(null);
        return;
      }
      router.push(localizePath(locale, sessionPath(res.data.sessionId)));
    } catch {
      toast.error(formatError(t.errors, locale, { code: "unknown" }));
      setOpening(null);
    }
  };

  const card = (g: BoardGroup, highlight = false) => (
    <GroupCard
      key={g.groupId}
      g={g}
      canAdd={canAdd}
      highlight={highlight}
      opening={opening}
      onOpen={(id) => void open(id)}
    />
  );
  const rest = board.today.filter((g) => g.groupId !== board.onNow?.groupId);

  return (
    <div className="flex flex-col gap-6">
      {board.onNow && (
        <section className="flex flex-col gap-2">
          <h2 className="text-lg font-bold">{a.onNow}</h2>
          <ul>{card(board.onNow, true)}</ul>
        </section>
      )}
      <section className="flex flex-col gap-2">
        <h2 className="text-lg font-bold">{a.today}</h2>
        {board.today.length === 0 ? (
          <p className="rounded-xl bg-muted p-4 text-sm text-muted-foreground">{a.todayEmpty}</p>
        ) : rest.length > 0 ? (
          <ul className="flex flex-col gap-2">{rest.map((g) => card(g))}</ul>
        ) : null}
      </section>
      {board.others.length > 0 && (
        <details className="group flex flex-col gap-2">
          <summary className="cursor-pointer text-lg font-bold">
            {a.others} <span className="text-muted-foreground tabular-nums">({formatNumber(board.others.length, locale)})</span>
          </summary>
          <p className="mt-1 text-sm text-muted-foreground">{a.othersHint}</p>
          <ul className="mt-2 flex flex-col gap-2">{board.others.map((g) => card(g))}</ul>
        </details>
      )}
    </div>
  );
}
