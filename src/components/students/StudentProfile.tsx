"use client";

import Link from "next/link";
import { Fragment, useId, useRef, useState, useTransition, type KeyboardEvent, type ReactNode } from "react";
import { EllipsisIcon, PencilIcon } from "lucide-react";
import { toast } from "sonner";
import {
  deleteStudentAction,
  setStudentActiveAction,
} from "@/app/[lang]/(admin)/admin/students/[id]/actions";
import { restoreStudentAction } from "@/app/[lang]/(admin)/admin/students/actions";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { localizePath } from "@/i18n/config";
import { fill } from "@/i18n/fill";
import { formatDate, formatTime } from "@/i18n/format";
import { formatError } from "@/i18n/format-error";
import type { ClientDictionary } from "@/i18n/get-dictionary";
import { useI18n } from "@/i18n/I18nProvider";
import { localName } from "@/i18n/local-name";
import type { ActionResult } from "@/lib/action-result";
import { groupDisplayName } from "@/lib/group-name";
import { cn } from "@/lib/utils";
import type { BranchGroupOption, HistoryEntry, LevelOption, StudentDetail } from "@/server/students/student-reads";
import { CardsAndLogins } from "./CardsAndLogins";
import { StudentEditDialog } from "./StudentEditDialog";
import { StudentEnrollments } from "./StudentEnrollments";

// The student profile (spec §8.2): the header (name, ID, level, status, «تعديل» and a ⋯ menu),
// then the tabs: البيانات, المجموعات, الكارت والدخول, السجل, and المدفوعات, الحضور and
// الدرجات, which are disabled and marked «قريباً» until their stages are built.

/** What the actor may do here; the services check again. */
export type ProfilePermissions = {
  /** students.edit */
  edit: boolean;
  /** students.delete */
  delete: boolean;
  /** parents.view: the parent's page link */
  parentsView: boolean;
  /** parents.edit: the parent's login */
  parentsEdit: boolean;
};

type Tab = { key: string; label: string; panel?: ReactNode; soon?: boolean };

/** Tabs with the soon ones disabled; arrow keys, Home and End move between the enabled ones. */
function ProfileTabs({ label, tabs }: { label: string; tabs: Tab[] }) {
  const { t } = useI18n();
  const uid = useId();
  const enabled = tabs.filter((tab) => !tab.soon);
  const [active, setActive] = useState(enabled[0]?.key);
  const buttons = useRef(new Map<string, HTMLButtonElement | null>());

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const i = enabled.findIndex((tab) => tab.key === active);
    const rtl = getComputedStyle(e.currentTarget).direction === "rtl";
    const step = { ArrowRight: rtl ? -1 : 1, ArrowLeft: rtl ? 1 : -1 }[e.key as "ArrowRight" | "ArrowLeft"];
    let next = -1;
    if (step !== undefined) next = (i + step + enabled.length) % enabled.length;
    else if (e.key === "Home") next = 0;
    else if (e.key === "End") next = enabled.length - 1;
    if (next < 0) return;
    e.preventDefault();
    setActive(enabled[next].key);
    buttons.current.get(enabled[next].key)?.focus();
  };

  return (
    <div className="flex flex-col gap-4">
      <div
        role="tablist"
        aria-label={label}
        onKeyDown={onKeyDown}
        className="flex gap-1 overflow-x-auto rounded-lg bg-muted p-1"
      >
        {tabs.map((tab) => {
          const selected = tab.key === active;
          return (
            <button
              key={tab.key}
              ref={(el) => {
                buttons.current.set(tab.key, el);
              }}
              type="button"
              role="tab"
              id={`${uid}-tab-${tab.key}`}
              aria-selected={selected}
              aria-controls={tab.soon ? undefined : `${uid}-panel-${tab.key}`}
              disabled={tab.soon}
              tabIndex={selected ? 0 : -1}
              onClick={() => setActive(tab.key)}
              className={cn(
                "flex shrink-0 items-center gap-1.5 rounded-md px-3 py-1.5 text-sm font-medium whitespace-nowrap outline-none transition-colors focus-visible:ring-3 focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-60",
                selected ? "bg-background text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground",
              )}
            >
              {tab.label}
              {tab.soon && (
                <Badge variant="outline" className="text-[0.65rem]">
                  {t.students.soon}
                </Badge>
              )}
            </button>
          );
        })}
      </div>
      {enabled.map((tab) => (
        <div
          key={tab.key}
          role="tabpanel"
          id={`${uid}-panel-${tab.key}`}
          aria-labelledby={`${uid}-tab-${tab.key}`}
          hidden={tab.key !== active}
          className="flex flex-col gap-6"
        >
          {tab.panel}
        </div>
      ))}
    </div>
  );
}

type Confirm = "deactivate" | "delete";

/** «تعديل» and the ⋯ menu: deactivate or reactivate, delete, restore, each by permission. */
function HeaderActions({
  student,
  levels,
  permissions,
}: {
  student: StudentDetail;
  levels: LevelOption[] | null;
  permissions: ProfilePermissions;
}) {
  const { t, locale } = useI18n();
  const s = t.students;
  const [editOpen, setEditOpen] = useState(false);
  const [confirm, setConfirm] = useState<Confirm | null>(null);
  const [pending, start] = useTransition();

  const run = (call: () => Promise<ActionResult>, done: string) =>
    start(async () => {
      const res = await call();
      if (res.ok) toast.success(done);
      else toast.error(formatError(t.errors, locale, res.error));
    });

  const canEdit = permissions.edit && !student.deleted;
  const items: ReactNode[] = [];
  if (canEdit) {
    items.push(
      student.status === "active" ? (
        <DropdownMenuItem key="deactivate" onSelect={() => setConfirm("deactivate")}>
          {s.deactivate}
        </DropdownMenuItem>
      ) : (
        <DropdownMenuItem key="activate" onSelect={() => run(() => setStudentActiveAction(student.id, true), s.activated)}>
          {s.activate}
        </DropdownMenuItem>
      ),
    );
  }
  if (permissions.delete) {
    items.push(
      student.deleted ? (
        <DropdownMenuItem key="restore" onSelect={() => run(() => restoreStudentAction(student.id), s.restored)}>
          {s.restore}
        </DropdownMenuItem>
      ) : (
        <DropdownMenuItem key="delete" variant="destructive" onSelect={() => setConfirm("delete")}>
          {s.delete}
        </DropdownMenuItem>
      ),
    );
  }

  const name = <bdi>{student.fullName}</bdi>;
  const dialog =
    confirm === "deactivate"
      ? {
          title: s.deactivateTitle,
          body: fill(s.deactivateBody, { name }),
          label: s.deactivate,
          act: () => run(() => setStudentActiveAction(student.id, false), s.deactivated),
        }
      : confirm === "delete"
        ? {
            title: s.deleteTitle,
            body: fill(s.deleteBody, { name }),
            label: s.delete,
            act: () => run(() => deleteStudentAction(student.id), s.deletedDone),
          }
        : null;

  return (
    <div className="flex gap-2">
      {canEdit && levels && (
        <>
          <Button variant="outline" onClick={() => setEditOpen(true)}>
            <PencilIcon aria-hidden />
            {s.edit}
          </Button>
          <StudentEditDialog student={student} levels={levels} open={editOpen} onOpenChange={setEditOpen} />
        </>
      )}
      {items.length > 0 && (
        // Not modal: an item opens a confirm dialog, which must not inherit the menu's focus lock.
        <DropdownMenu modal={false}>
          <DropdownMenuTrigger asChild>
            <Button variant="outline" size="icon" aria-label={s.moreActions} disabled={pending}>
              <EllipsisIcon aria-hidden />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">{items}</DropdownMenuContent>
        </DropdownMenu>
      )}
      <AlertDialog open={dialog !== null} onOpenChange={(open) => !open && setConfirm(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{dialog?.title}</AlertDialogTitle>
            <AlertDialogDescription>{dialog?.body}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t.forms.cancel}</AlertDialogCancel>
            <AlertDialogAction variant="destructive" onClick={() => dialog?.act()}>
              {dialog?.label}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

/** A `dt`/`dd` pair, left out when there is no value. */
function Row({ label, children }: { label: string; children: ReactNode }) {
  if (children === null || children === undefined || children === "") return null;
  return (
    <>
      <dt className="text-muted-foreground">{label}</dt>
      <dd>{children}</dd>
    </>
  );
}

function DetailsTab({
  student,
  permissions,
  showBranch,
}: {
  student: StudentDetail;
  permissions: ProfilePermissions;
  showBranch: boolean;
}) {
  const { t, locale } = useI18n();
  const s = t.students;
  const p = student.parent;
  return (
    <>
      <section aria-labelledby="student-details" className="flex flex-col gap-4 rounded-xl bg-card p-4 ring-1 ring-foreground/10">
        <h2 id="student-details" className="text-lg font-bold">
          {s.detailsTitle}
        </h2>
        <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-sm">
          {showBranch && (
            <Row label={s.branch}>
              <bdi>{localName({ name: student.centerName, nameEn: student.centerNameEn }, locale)}</bdi>
            </Row>
          )}
          <Row label={s.level}>
            <bdi>{localName({ name: student.levelName, nameEn: student.levelNameEn }, locale)}</bdi>
          </Row>
          <Row label={s.gender}>{student.gender === "male" ? s.male : student.gender === "female" ? s.female : null}</Row>
          <Row label={s.studentPhone}>{student.phone && <bdi dir="ltr">{student.phone}</bdi>}</Row>
          <Row label={s.school}>{student.school && <bdi>{student.school}</bdi>}</Row>
          <Row label={s.address}>{student.address && <bdi>{student.address}</bdi>}</Row>
          <Row label={s.notes}>{student.notes && <bdi className="whitespace-pre-line">{student.notes}</bdi>}</Row>
          <Row label={s.registeredOn}>{formatDate(student.createdAt, locale)}</Row>
        </dl>
      </section>

      <section aria-labelledby="student-parent" className="flex flex-col gap-3 rounded-xl bg-card p-4 ring-1 ring-foreground/10">
        <h2 id="student-parent" className="text-lg font-bold">
          {s.parentTitle}
        </h2>
        <p className="text-sm">
          <span className="font-bold">
            <bdi>{p.name}</bdi>
          </span>{" "}
          · <bdi dir="ltr">{p.phone}</bdi>
          {p.phone2 && (
            <>
              {" "}
              · <span className="sr-only">{s.parentPhone2} </span>
              <bdi dir="ltr">{p.phone2}</bdi>
            </>
          )}
        </p>
        {p.siblings.length > 0 && (
          <p className="text-sm">
            <span className="text-muted-foreground">{s.siblings}: </span>
            {p.siblings.map((sib, i) => (
              <Fragment key={sib.id}>
                {i > 0 && s.listSeparator}
                <Link
                  href={localizePath(locale, `/admin/students/${sib.id}`)}
                  className="font-medium underline-offset-4 hover:underline"
                >
                  <bdi>{sib.fullName}</bdi> (<bdi>{sib.code}</bdi>)
                </Link>
              </Fragment>
            ))}
          </p>
        )}
        {permissions.parentsView && (
          <Link
            href={localizePath(locale, `/admin/parents/${p.id}`)}
            className="w-fit text-sm font-medium underline underline-offset-4"
          >
            {s.openParent}
          </Link>
        )}
      </section>
    </>
  );
}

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

function HistoryTab({ history }: { history: HistoryEntry[] }) {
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

/**
 * The whole profile. `options` (the student's branch's levels and groups) is null without
 * `students.edit`; `showBranch` names the branch in "All branches".
 */
export function StudentProfile({
  student,
  history,
  options,
  permissions,
  showBranch,
}: {
  student: StudentDetail;
  history: HistoryEntry[];
  options: { levels: LevelOption[]; groups: BranchGroupOption[] } | null;
  permissions: ProfilePermissions;
  showBranch: boolean;
}) {
  const { t, locale } = useI18n();
  const s = t.students;
  const statusBadge = student.deleted ? (
    <Badge variant="destructive">{s.deletedStudent}</Badge>
  ) : student.status === "inactive" ? (
    <Badge variant="secondary">{s.inactive}</Badge>
  ) : (
    <Badge>{s.active}</Badge>
  );

  return (
    <>
      <header className="flex flex-wrap items-start gap-3">
        <div className="me-auto flex min-w-0 flex-col gap-1">
          <h1 className="text-2xl font-black">
            <bdi>{student.fullName}</bdi>
          </h1>
          <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-muted-foreground">
            <span className="text-lg font-black text-brand-800 dark:text-brand-300">
              <span className="sr-only">{s.studentId} </span>
              <bdi>{student.code}</bdi>
            </span>
            <span aria-hidden>·</span>
            <bdi>{localName({ name: student.levelName, nameEn: student.levelNameEn }, locale)}</bdi>
            {statusBadge}
          </p>
        </div>
        <HeaderActions student={student} levels={options?.levels ?? null} permissions={permissions} />
      </header>

      {student.deleted && (
        <p role="status" className="rounded-xl bg-destructive/10 p-3 text-sm text-destructive">
          {s.deletedBanner}
        </p>
      )}

      <ProfileTabs
        label={s.tabsLabel}
        tabs={[
          {
            key: "details",
            label: s.tabDetails,
            panel: <DetailsTab student={student} permissions={permissions} showBranch={showBranch} />,
          },
          {
            key: "groups",
            label: s.tabGroups,
            panel: (
              <StudentEnrollments
                studentId={student.id}
                studentName={student.fullName}
                enrollments={student.enrollments}
                groups={options?.groups ?? []}
                canEdit={permissions.edit && options !== null}
                canEnrol={student.status === "active" && !student.deleted}
              />
            ),
          },
          {
            key: "card",
            label: s.tabCard,
            panel: (
              <CardsAndLogins
                student={{
                  id: student.id,
                  code: student.code,
                  fullName: student.fullName,
                  deleted: student.deleted,
                  branchName: student.centerName,
                }}
                cards={student.cards}
                login={student.login}
                parentLogin={student.parentLogin}
                parentId={student.parent.id}
                canEdit={permissions.edit}
                canEditParent={permissions.parentsEdit}
              />
            ),
          },
          { key: "history", label: s.tabHistory, panel: <HistoryTab history={history} /> },
          { key: "payments", label: s.tabPayments, soon: true },
          { key: "attendance", label: s.tabAttendance, soon: true },
          { key: "grades", label: s.tabGrades, soon: true },
        ]}
      />
    </>
  );
}
