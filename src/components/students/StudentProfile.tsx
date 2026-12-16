"use client";

import Link from "next/link";
import { Fragment, useId, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { fill } from "@/i18n/fill";
import { StudentAttendanceTab } from "@/components/attendance/StudentAttendanceTab";
import { StudentPaymentsTab, type MoneyRights } from "@/components/payments/StudentPaymentsTab";
import { Badge } from "@/components/ui/badge";
import { localizePath } from "@/i18n/config";
import { formatDate } from "@/i18n/format";
import { useI18n } from "@/i18n/I18nProvider";
import { localName } from "@/i18n/local-name";
import { cn } from "@/lib/utils";
import type { StudentAttendance } from "@/server/attendance/history";
import type { StudentMoney } from "@/server/payments/student-money";
import type { BranchGroupOption, HistoryEntry, LevelOption, StudentDetail } from "@/server/students/student-reads";
import { CardsAndLogins } from "./CardsAndLogins";
import { HeaderActions } from "./HeaderActions";
import { HistoryTab } from "./HistoryTab";
import { StudentEnrollments } from "./StudentEnrollments";

// The student profile (spec §8.2): the header (name, ID, level, status, «تعديل» and a ⋯ menu),
// then the tabs: البيانات, المجموعات, الكارت والدخول, السجل, الحضور (with `attendance.view`,
// spec 2026-12-14-attendance-design §5.3), المدفوعات (with `payments.view`, spec
// 2026-12-14-payments-design §5.9), and الدرجات, which is disabled and marked «قريباً» until its
// stage is built.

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

/**
 * The whole profile. `options` (the student's branch's levels and groups) is null without
 * `students.edit`; `attendance` is null (no «الحضور» tab) without `attendance.view`;
 * `payments` is null (no «المدفوعات» tab) without `payments.view`; `showBranch` names the branch
 * in "All branches".
 */
export function StudentProfile({
  student,
  history,
  attendance = null,
  payments = null,
  options,
  permissions,
  showBranch,
  retiredCode,
}: {
  student: StudentDetail;
  history: HistoryEntry[];
  /** The student's attendance history; null (or left out) without `attendance.view`. */
  attendance?: StudentAttendance | null;
  /** The student's money and what the viewer may do with it; null (or left out) without `payments.view`. */
  payments?: { money: StudentMoney; rights: MoneyRights; chooseBranch: boolean } | null;
  options: { levels: LevelOption[]; groups: BranchGroupOption[] } | null;
  permissions: ProfilePermissions;
  showBranch: boolean;
  /** A retired card of this student that was just scanned (already checked by the page). */
  retiredCode?: string;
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

      {retiredCode && (
        <p role="status" className="rounded-xl bg-brand-50 p-3 text-sm dark:bg-white/10">
          {fill(s.retiredCardNotice, { code: <bdi>{retiredCode}</bdi> })}
        </p>
      )}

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
          ...(attendance
            ? [{ key: "attendance", label: s.tabAttendance, panel: <StudentAttendanceTab history={attendance} /> }]
            : []),
          ...(payments
            ? [
                {
                  key: "payments",
                  label: s.tabPayments,
                  panel: (
                    <StudentPaymentsTab
                      key={student.id}
                      student={{ id: student.id, name: student.fullName, deleted: student.deleted }}
                      {...payments}
                    />
                  ),
                },
              ]
            : []),
          { key: "grades", label: s.tabGrades, soon: true },
        ]}
      />
    </>
  );
}
