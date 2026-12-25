import type { Metadata } from "next";
import { ArrowLeft } from "lucide-react";
import Link from "next/link";
import { Suspense } from "react";
import { AdminNotFound } from "@/components/AdminNotFound";
import { GroupSessionsTab, TakeAttendanceButton } from "@/components/attendance/GroupSessionsTab";
import { CapacityBadge } from "@/components/groups/CapacityBadge";
import { ExamDialog } from "@/components/exams/ExamDialog";
import { ExamsTable } from "@/components/exams/ExamLists";
import { GroupRoster } from "@/components/groups/GroupRoster";
import { GroupStatusButton } from "@/components/groups/GroupStatusButton";
import { GroupTabs } from "@/components/groups/GroupTabs";
import { PausesPanel } from "@/components/groups/PausesPanel";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { db } from "@/db/client";
import { DEFAULT_LOCALE, isLocale, localizePath } from "@/i18n/config";
import { currentLocale } from "@/i18n/current-locale";
import { formatNumber, formatTime, formatWeekdays } from "@/i18n/format";
import { getDictionary } from "@/i18n/get-dictionary";
import { interpolate } from "@/i18n/interpolate";
import { localName } from "@/i18n/local-name";
import { formatMoneyPiasters } from "@/lib/money";
import { can } from "@/lib/permissions";
import { cairoDate } from "@/lib/cairo-today";
import { groupSessions } from "@/server/attendance/history";
import { listExams } from "@/server/exams/exams";
import { guardPage, loadOrNull, parseId } from "@/server/guard";
import { getGroup } from "@/server/setup/groups";
import { groupOccupancy, groupRoster } from "@/server/students/enrollments";

type Props = PageProps<"/[lang]/admin/groups/[id]">;

export async function generateMetadata({ params }: Pick<Props, "params">): Promise<Metadata> {
  const { lang } = await params;
  const dict = await getDictionary(isLocale(lang) ? lang : DEFAULT_LOCALE);
  return { title: dict.meta.titles.groups };
}

/**
 * One group with its pauses and how full its room is; with `students.view`, a «الطلاب» tab
 * holds the roster; with `attendance.view`, a «الحصص» tab lists its sessions; with
 * `exams.view`, an «الامتحانات» tab lists its exams; with
 * `attendance.add`, «خد الغياب» opens today's session. The shell is static; the id is read
 * under Suspense (see layout), so no attendance table is read at build time.
 */
export default function GroupPage({ params }: Pick<Props, "params">) {
  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col gap-6 px-4 py-5 md:px-8 md:py-8">
      <Suspense fallback={<div aria-hidden className="min-h-64" />}>
        <Group params={params} />
      </Suspense>
    </div>
  );
}

async function Group({ params }: Pick<Props, "params">) {
  const guard = await guardPage("groups.view");
  if (!guard) return <AdminNotFound />;
  const { actor, scope } = guard;
  const { id } = await params;
  const group = await loadOrNull(() => getGroup(db, actor, scope, parseId(id)));
  if (!group) return <AdminNotFound />;

  const locale = await currentLocale();
  const s = (await getDictionary(locale)).client.groups;
  const canEdit = can(actor, "groups.edit");
  const canSeeStudents = can(actor, "students.view");
  // «خد الغياب» opens today's session: an active group, in a one-branch scope (writes need one).
  const canTake = can(actor, "attendance.add") && group.active && scope.kind === "one";
  const title = localName(group.subject, locale);
  const canAddExam = can(actor, "exams.add") && group.active && scope.kind === "one";
  const [occupancyMap, roster, sessions, exams] = await Promise.all([
    groupOccupancy(db, scope, [group.id]),
    canSeeStudents ? groupRoster(db, actor, scope, group.id) : null,
    can(actor, "attendance.view") ? groupSessions(db, actor, scope, group.id) : null,
    can(actor, "exams.view") ? listExams(db, actor, scope, { groupId: group.id }) : null,
  ]);
  const occupancy = occupancyMap.get(group.id) ?? { enrolled: 0, capacity: group.room.capacity };

  const header = (
    <div className="flex flex-wrap items-center gap-2">
      <h1 id="group-heading" className="me-auto text-2xl font-black">
        <bdi>{title}</bdi>
      </h1>
      <Badge variant={group.active ? "default" : "secondary"}>{group.active ? s.active : s.inactive}</Badge>
      {group.showOnWebsite && <Badge variant="secondary">{s.onWebsite}</Badge>}
      {canTake && <TakeAttendanceButton groupId={group.id} />}
    </div>
  );

  const details = (
    <>
      <section aria-labelledby="group-details-heading" className="flex flex-col gap-4 rounded-xl bg-card p-4 ring-1 ring-foreground/10">
        <h2 id="group-details-heading" className="sr-only">
          {s.detailsTitle}
        </h2>
        <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-sm">
          {scope.kind === "all" && (
            <>
              <dt className="text-muted-foreground">{s.branch}</dt>
              <dd>
                <bdi>{localName({ name: group.centerName, nameEn: group.centerNameEn }, locale)}</bdi>
              </dd>
            </>
          )}
          <dt className="text-muted-foreground">{s.level}</dt>
          <dd>
            <bdi>{localName(group.level, locale)}</bdi>
          </dd>
          <dt className="text-muted-foreground">{s.teacher}</dt>
          <dd>
            <bdi>{localName(group.teacher, locale)}</bdi>
          </dd>
          <dt className="text-muted-foreground">{s.room}</dt>
          <dd className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <span>
              <bdi>{group.room.name}</bdi> ·{" "}
              {interpolate(s.capacityValue, { count: formatNumber(group.room.capacity, locale) })}
            </span>
            <CapacityBadge enrolled={occupancy.enrolled} capacity={occupancy.capacity} locale={locale} t={s} />
          </dd>
          <dt className="text-muted-foreground">{s.schedule}</dt>
          <dd>
            {formatWeekdays(group.weekdays, locale)}
            <br />
            {formatTime(group.startTime, locale)} – {formatTime(group.endTime, locale)}
          </dd>
          <dt className="text-muted-foreground">{s.fee}</dt>
          <dd className="font-bold">{formatMoneyPiasters(group.monthlyFee, locale)}</dd>
        </dl>

        {canEdit && (
          <div className="flex flex-wrap gap-2">
            <Button asChild>
              <Link href={localizePath(locale, `/admin/groups/${group.id}/edit`)}>{s.edit}</Link>
            </Button>
            <GroupStatusButton groupId={group.id} active={group.active} />
          </div>
        )}
      </section>

      <PausesPanel groupId={group.id} pauses={group.pauses} canEdit={canEdit} />

    </>
  );

  const tabs = [
    { key: "details", label: s.detailsTab, panel: details },
    ...(roster
      ? [
          {
            key: "students",
            label: s.rosterTab,
            panel: (
              <GroupRoster
                groupId={group.id}
                groupFee={group.monthlyFee}
                groupActive={group.active}
                rows={roster}
                occupancy={occupancy}
                canEdit={can(actor, "students.edit")}
              />
            ),
          },
        ]
      : []),
    ...(sessions ? [{ key: "sessions", label: s.sessionsTab, panel: <GroupSessionsTab sessions={sessions} /> }] : []),
    ...(exams
      ? [
          {
            key: "exams",
            label: s.examsTab,
            panel: (
              <section className="flex flex-col items-start gap-4 rounded-xl bg-card p-4 ring-1 ring-foreground/10">
                {canAddExam && (
                  <ExamDialog groups={[{ id: group.id, group }]} today={cairoDate(new Date())} />
                )}
                <ExamsTable exams={exams} showGroup={false} />
              </section>
            ),
          },
        ]
      : []),
  ];

  return (
    <>
      <Link
        href={localizePath(locale, "/admin/groups")}
        className="inline-flex w-fit items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground"
      >
        <ArrowLeft aria-hidden className="size-4 rtl:rotate-180" />
        {s.back}
      </Link>

      {header}

      {tabs.length > 1 ? <GroupTabs label={s.tabsLabel} tabs={tabs} /> : details}
    </>
  );
}
