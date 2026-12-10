"use client";

import { fill } from "@/i18n/fill";
import { formatDate, formatTime } from "@/i18n/format";
import type { ClientDictionary } from "@/i18n/get-dictionary";
import { useI18n } from "@/i18n/I18nProvider";
import { groupDisplayName } from "@/lib/group-name";
import type { HistoryEntry } from "@/server/students/student-reads";

// The student profile's «السجل» tab: the student's activity, newest first.

/** Maps a stored action to its line in «السجل». */
const HISTORY_KEYS: Record<string, keyof ClientDictionary["students"]["historyActions"]> = {
  "student.register": "register",
  "student.update": "update",
  "student.activate": "activate",
  "student.deactivate": "deactivate",
  "student.delete": "delete",
  "student.restore": "restore",
  "student.card_replace": "cardReplace",
  "student.card_reprint": "cardReprint",
  "enrollment.create": "enrollmentCreate",
  "enrollment.end": "enrollmentEnd",
  "enrollment.fee": "enrollmentFee",
  "login.create": "loginCreate",
  "login.password_reset": "loginReset",
  "login.activate": "loginActivate",
  "login.deactivate": "loginDeactivate",
};

export function HistoryTab({ history }: { history: HistoryEntry[] }) {
  const { t, locale } = useI18n();
  const s = t.students;
  const text = (v: unknown) => (typeof v === "string" ? v : "");
  return (
    <section aria-labelledby="student-history" className="flex flex-col gap-3 rounded-xl bg-card p-4 ring-1 ring-foreground/10">
      <div>
        <h2 id="student-history" className="text-lg font-bold">
          {s.historyTitle}
        </h2>
        <p className="text-xs text-muted-foreground">{s.historyNote}</p>
      </div>
      {history.length === 0 ? (
        <p className="text-sm text-muted-foreground">{s.historyEmpty}</p>
      ) : (
        <ol className="flex flex-col gap-2">
          {history.map((h) => {
            const d = h.details;
            const line = fill(s.historyActions[HISTORY_KEYS[h.action] ?? "other"], {
              code: <bdi>{text(d.code)}</bdi>,
              from: <bdi>{text(d.from)}</bdi>,
              to: <bdi>{text(d.to)}</bdi>,
              username: <bdi dir="ltr">{text(d.username)}</bdi>,
              group: <bdi>{h.group ? groupDisplayName(h.group, locale) : s.historyAGroup}</bdi>,
            });
            const hhmm = new Intl.DateTimeFormat("en-GB", {
              hour: "2-digit",
              minute: "2-digit",
              hourCycle: "h23",
              timeZone: "Africa/Cairo",
            }).format(h.createdAt);
            return (
              <li key={h.id} className="flex flex-col gap-0.5 rounded-lg bg-muted/50 px-3 py-2 text-sm">
                <p className="font-medium">{line}</p>
                <p className="text-xs text-muted-foreground">
                  {formatDate(h.createdAt, locale)} · {formatTime(hhmm, locale)}
                  {h.actorName && <> · {fill(s.historyBy, { name: <bdi>{h.actorName}</bdi> })}</>}
                </p>
              </li>
            );
          })}
        </ol>
      )}
    </section>
  );
}
