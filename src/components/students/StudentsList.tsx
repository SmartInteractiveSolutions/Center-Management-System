"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { PlusIcon, TriangleAlertIcon } from "lucide-react";
import { toast } from "sonner";
import { lookupCardAction } from "@/app/[lang]/(admin)/admin/cards/actions";
import { restoreStudentAction } from "@/app/[lang]/(admin)/admin/students/actions";
import { selectClass } from "@/components/forms/FormField";
import { ScanField } from "@/components/scan/ScanField";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { localizePath } from "@/i18n/config";
import { fill } from "@/i18n/fill";
import { formatNumber } from "@/i18n/format";
import { formatError } from "@/i18n/format-error";
import { useI18n } from "@/i18n/I18nProvider";
import { interpolate } from "@/i18n/interpolate";
import { localName } from "@/i18n/local-name";
import { groupDisplayName } from "@/lib/group-name";
import { createLatest } from "@/lib/latest-request";
import { parseScannedCode } from "@/lib/student-code";
import type { GroupOption, LevelOption, StudentRow } from "@/server/students/student-reads";
import { NewStudentDialog, type BlankCard } from "./NewStudentDialog";

// The Students page (spec §8.3): the search box is a scan field, then filters, then the cards.

export type StudentFilters = {
  q: string;
  levelId: string;
  groupId: string;
  status: "" | "active" | "inactive" | "deleted";
};

/** What a search-box entry leads to. */
export type SearchScan =
  | { kind: "register"; lookup: BlankCard }
  /** `retiredCode`: the scanned card was one of the student's retired ones, so the profile says so. */
  | { kind: "open"; studentId: string; retiredCode?: string }
  | { kind: "deleted"; studentId: string; name: string; code: string }
  | { kind: "filter"; q: string }
  /** The look-up didn't answer (offline, say). */
  | { kind: "failed" };

/**
 * What Enter in the search box does. Anything shaped like a card code is looked up in the
 * branch: a blank card registers, a student's card (active or retired) opens them, a deleted
 * student's card says so. Everything else, and every code in "All branches" (a card is read
 * against one branch), filters the list by the text. A look-up that throws (offline) is
 * `failed`. Null for an empty box.
 */
export async function resolveSearchScan(raw: string, branchChosen: boolean): Promise<SearchScan | null> {
  const q = raw.trim().slice(0, 80);
  if (!q) return null;
  const filter = { kind: "filter", q } as const;
  // Only a code-shaped entry costs a round trip; names and phones go straight to the list.
  if (!branchChosen || !parseScannedCode(q)) return filter;
  let res;
  try {
    res = await lookupCardAction(raw);
  } catch {
    return { kind: "failed" };
  }
  if (!res.ok) return filter;
  const card = res.data;
  if (card.kind === "blank") return { kind: "register", lookup: card };
  if (card.kind === "active") {
    return card.deleted
      ? { kind: "deleted", studentId: card.studentId, name: card.studentName, code: card.studentCode }
      : { kind: "open", studentId: card.studentId };
  }
  if (card.kind === "retired" && card.studentId) {
    return { kind: "open", studentId: card.studentId, retiredCode: card.code };
  }
  return filter;
}

const STATUSES = ["active", "inactive", "deleted"] as const;

/** «طالب محذوف»: a deleted student's card was scanned; restore is offered to those allowed. */
function DeletedNotice({
  scan,
  canRestore,
}: {
  scan: Extract<SearchScan, { kind: "deleted" }>;
  canRestore: boolean;
}) {
  const { t, locale } = useI18n();
  const s = t.students;
  const router = useRouter();
  const [pending, start] = useTransition();
  const restore = () =>
    start(async () => {
      const res = await restoreStudentAction(scan.studentId);
      if (res.ok) {
        toast.success(s.restored);
        router.push(localizePath(locale, `/admin/students/${scan.studentId}`));
      } else {
        toast.error(formatError(t.errors, locale, res.error));
      }
    });
  return (
    <div role="status" className="flex flex-wrap items-center gap-3 rounded-xl border border-destructive/40 bg-destructive/10 p-3 text-sm">
      <TriangleAlertIcon aria-hidden className="size-4 shrink-0 text-destructive" />
      <div className="me-auto min-w-0">
        <p className="font-bold">{s.deletedStudent}</p>
        <p>
          {fill(s.deletedNotice, { name: <bdi>{scan.name}</bdi> })} · <bdi>{scan.code}</bdi>
        </p>
      </div>
      {canRestore && (
        <Button type="button" size="sm" onClick={restore} disabled={pending} aria-busy={pending}>
          {s.restore}
        </Button>
      )}
    </div>
  );
}

/** One student's card: ID in orange, name, level, groups and parent phone; it opens the profile. */
function StudentCard({ student, showBranch }: { student: StudentRow; showBranch: boolean }) {
  const { t, locale } = useI18n();
  const s = t.students;
  return (
    <li className="rounded-xl bg-card ring-1 ring-foreground/10 transition-colors focus-within:ring-ring/60 hover:bg-muted/40">
      <Link
        href={localizePath(locale, `/admin/students/${student.id}`)}
        className="flex flex-col gap-3 rounded-xl p-4 outline-none"
      >
        <div className="flex flex-wrap items-center gap-1.5">
          <div className="me-auto min-w-0">
            <span className="sr-only">{s.studentId} </span>
            <bdi className="text-sm font-bold text-brand-800 dark:text-brand-300">{student.code}</bdi>
            <h2 className="text-lg font-bold">
              <bdi>{student.fullName}</bdi>
            </h2>
          </div>
          {showBranch && (
            <Badge variant="outline">
              <bdi>{localName({ name: student.centerName, nameEn: student.centerNameEn }, locale)}</bdi>
            </Badge>
          )}
          {student.deleted ? (
            <Badge variant="destructive">{s.deletedStudent}</Badge>
          ) : (
            student.status === "inactive" && <Badge variant="secondary">{s.inactive}</Badge>
          )}
        </div>
        <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-sm">
          <dt className="text-muted-foreground">{s.level}</dt>
          <dd>
            <bdi>{localName({ name: student.levelName, nameEn: student.levelNameEn }, locale)}</bdi>
          </dd>
          <dt className="text-muted-foreground">{s.groups}</dt>
          <dd>
            {student.groups.length === 0 ? (
              <span className="text-muted-foreground">{s.noGroups}</span>
            ) : (
              <ul className="flex flex-col gap-0.5">
                {student.groups.map((g, i) => (
                  <li key={i}>
                    <bdi>{groupDisplayName(g, locale)}</bdi>
                  </li>
                ))}
              </ul>
            )}
          </dd>
          <dt className="text-muted-foreground">{s.parentPhone}</dt>
          <dd>
            <bdi dir="ltr">{student.parentPhone}</bdi>
          </dd>
        </dl>
      </Link>
    </li>
  );
}

/**
 * The Students page body. `branchChosen` is false in "All branches": codes then only filter,
 * the level and group filters (one branch's) are hidden, and «طالب جديد» asks for a branch.
 * `truncated`: more matched than are shown, so a line under the list says to narrow it.
 * `initialScan` is for tests: the state a search-box scan leaves behind.
 */
export function StudentsList({
  rows,
  truncated = false,
  filters,
  levels,
  groups,
  canAdd,
  canRestore,
  branchChosen,
  showBranch,
  initialScan,
}: {
  rows: StudentRow[];
  truncated?: boolean;
  filters: StudentFilters;
  levels: LevelOption[];
  groups: GroupOption[];
  canAdd: boolean;
  canRestore: boolean;
  branchChosen: boolean;
  showBranch: boolean;
  initialScan?: SearchScan | null;
}) {
  const { t, locale } = useI18n();
  const s = t.students;
  const router = useRouter();
  const [dialog, setDialog] = useState<{ open: boolean; n: number; checked?: BlankCard }>(() =>
    initialScan?.kind === "register" && canAdd
      ? { open: true, n: 1, checked: initialScan.lookup }
      : { open: false, n: 0 },
  );
  const [deleted, setDeleted] = useState<Extract<SearchScan, { kind: "deleted" }> | null>(
    initialScan?.kind === "deleted" ? initialScan : null,
  );
  const [searching, startSearch] = useTransition();
  // Two scans in a row: only the newer answer counts, however the replies arrive.
  const [latest] = useState(createLatest);

  const pathWith = (over: Partial<StudentFilters>) => {
    const f = { ...filters, ...over };
    const p = new URLSearchParams();
    if (f.q) p.set("q", f.q);
    if (f.levelId) p.set("level", f.levelId);
    if (f.groupId) p.set("group", f.groupId);
    if (f.status) p.set("status", f.status);
    const qs = p.toString();
    return localizePath(locale, `/admin/students${qs ? `?${qs}` : ""}`);
  };

  const onCode = (raw: string) =>
    startSearch(async () => {
      setDeleted(null);
      const { current, value: scan } = await latest(() => resolveSearchScan(raw, branchChosen));
      if (!current || !scan) return;
      if (scan.kind === "failed") {
        toast.error(formatError(t.errors, locale, { code: "unknown" }));
      } else if (scan.kind === "register" && canAdd) {
        setDialog((d) => ({ open: true, n: d.n + 1, checked: scan.lookup }));
      } else if (scan.kind === "register") {
        router.push(pathWith({ q: scan.lookup.code }));
      } else if (scan.kind === "open") {
        router.push(
          localizePath(
            locale,
            `/admin/students/${scan.studentId}` +
              (scan.retiredCode ? `?retired=${encodeURIComponent(scan.retiredCode)}` : ""),
          ),
        );
      } else if (scan.kind === "deleted") {
        setDeleted(scan);
      } else {
        router.push(pathWith({ q: scan.q }));
      }
    });

  const filtered = !!(filters.q || filters.levelId || filters.groupId || filters.status);

  return (
    <section aria-labelledby="students-heading" className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 id="students-heading" className="text-2xl font-black">
          {s.title}
        </h1>
        {canAdd && (
          <Button onClick={() => setDialog((d) => ({ open: true, n: d.n + 1 }))}>
            <PlusIcon aria-hidden />
            {s.add}
          </Button>
        )}
      </div>

      <div role="search" className="flex flex-col gap-3 rounded-xl bg-card p-4 ring-1 ring-foreground/10">
        <ScanField onCode={onCode} label={s.search} hint={s.searchHint} autoFocus pending={searching} />
        {filters.q && (
          <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
            <span>{fill(s.searchingFor, { q: <bdi>{filters.q}</bdi> })}</span>
            <Link href={pathWith({ q: "" })} className="font-medium underline underline-offset-4">
              {s.clearSearch}
            </Link>
          </p>
        )}
        <form
          method="get"
          action={localizePath(locale, "/admin/students")}
          aria-label={s.filtersLabel}
          className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4"
        >
          {filters.q && <input type="hidden" name="q" value={filters.q} />}
          {branchChosen && (
            <>
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="students-level">{s.level}</Label>
                <select id="students-level" name="level" defaultValue={filters.levelId} className={selectClass}>
                  <option value="">{s.allLevels}</option>
                  {levels.map((l) => (
                    <option key={l.id} value={l.id}>
                      {localName(l, locale)}
                    </option>
                  ))}
                </select>
              </div>
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="students-group">{s.group}</Label>
                <select id="students-group" name="group" defaultValue={filters.groupId} className={selectClass}>
                  <option value="">{s.allGroups}</option>
                  {groups.map((g) => {
                    const name = groupDisplayName(g.group, locale);
                    return (
                      <option key={g.id} value={g.id}>
                        {g.active ? name : interpolate(s.stoppedGroup, { name })}
                      </option>
                    );
                  })}
                </select>
              </div>
            </>
          )}
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="students-status">{s.status}</Label>
            <select id="students-status" name="status" defaultValue={filters.status} className={selectClass}>
              <option value="">{s.allStatuses}</option>
              {STATUSES.map((st) => (
                <option key={st} value={st}>
                  {s[st]}
                </option>
              ))}
            </select>
          </div>
          <div className="flex items-end gap-2">
            <Button type="submit" variant="outline">
              {s.applyFilters}
            </Button>
            {filtered && (
              <Button asChild variant="ghost">
                <Link href={localizePath(locale, "/admin/students")}>{s.clearFilters}</Link>
              </Button>
            )}
          </div>
        </form>
      </div>

      {deleted && <DeletedNotice scan={deleted} canRestore={canRestore} />}

      {rows.length === 0 ? (
        <p className="text-sm text-muted-foreground">{filtered ? s.emptyFiltered : s.empty}</p>
      ) : (
        <ul aria-label={s.listLabel} className="grid gap-3 md:grid-cols-2 lg:grid-cols-3">
          {rows.map((r) => (
            <StudentCard key={r.id} student={r} showBranch={showBranch} />
          ))}
        </ul>
      )}
      {truncated && (
        <p role="status" className="text-sm text-muted-foreground">
          {interpolate(s.truncated, { count: formatNumber(rows.length, locale) })}
        </p>
      )}

      {canAdd && (
        <NewStudentDialog
          key={dialog.n}
          levels={levels}
          groups={groups}
          canWrite={branchChosen}
          open={dialog.open}
          onOpenChange={(open) => setDialog((d) => ({ ...d, open }))}
          checked={dialog.checked}
        />
      )}
    </section>
  );
}
