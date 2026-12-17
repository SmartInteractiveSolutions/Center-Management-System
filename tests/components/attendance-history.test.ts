import { createElement, type ComponentProps, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import ar from "@/i18n/dictionaries/ar.json";
import en from "@/i18n/dictionaries/en.json";
import { I18nProvider } from "@/i18n/I18nProvider";
import type { GroupSessionRow, StudentAttendance } from "@/server/attendance/history";
import type { StudentDetail } from "@/server/students/student-reads";

// History on the student profile and the group page (spec 2026-12-14-attendance-design §5.3).
// Static rendering runs no clicks: the button stand-in keeps each handler by its label.
const h = vi.hoisted(() => ({ clicks: new Map<string, () => unknown>(), push: null as null | ((p: string) => void) }));

vi.mock("server-only", () => ({}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: (p: string) => h.push?.(p), replace: vi.fn(), refresh: vi.fn() }),
}));
vi.mock("@/app/[lang]/(admin)/admin/attendance/actions", () => ({ openSessionAction: vi.fn() }));
vi.mock("@/app/[lang]/(admin)/admin/students/[id]/actions", () => ({
  updateStudentAction: vi.fn(),
  setStudentActiveAction: vi.fn(),
  deleteStudentAction: vi.fn(),
  assignNewCardAction: vi.fn(),
  lookupNewCardAction: vi.fn(),
  getStudentCardPrintDataAction: vi.fn(),
  reprintRecordedAction: vi.fn(),
  createLinkedLoginAction: vi.fn(),
  resetLinkedLoginPasswordAction: vi.fn(),
  setLinkedLoginActiveAction: vi.fn(),
}));
vi.mock("@/app/[lang]/(admin)/admin/students/actions", () => ({
  findParentByPhoneAction: vi.fn(),
  registerStudentAction: vi.fn(),
  restoreStudentAction: vi.fn(),
}));
vi.mock("@/app/[lang]/(admin)/admin/payments/actions", () => ({
  studentMoneyAction: vi.fn(),
  voidPaymentAction: vi.fn(),
  waiveChargeAction: vi.fn(),
  adjustChargeAction: vi.fn(),
  refundCreditAction: vi.fn(),
}));
vi.mock("@/app/[lang]/(admin)/admin/cards/actions", () => ({
  getBatchPrintDataAction: vi.fn(),
  lookupCardAction: vi.fn(),
}));
vi.mock("@/app/[lang]/(admin)/admin/groups/[id]/roster-actions", () => ({
  enrollStudentAction: vi.fn(),
  endEnrollmentAction: vi.fn(),
  setEnrollmentFeeAction: vi.fn(),
}));

vi.mock("@/components/ui/button", async () => {
  const { createElement, isValidElement, cloneElement } = await import("react");
  const text = (n: unknown): string =>
    typeof n === "string" || typeof n === "number"
      ? String(n)
      : Array.isArray(n)
        ? n.map(text).join("")
        : isValidElement(n)
          ? text((n.props as { children?: unknown }).children)
          : "";
  return {
    Button: ({ children, onClick, asChild, ...rest }: { children?: unknown; onClick?: () => unknown; asChild?: boolean } & Record<string, unknown>) => {
      if (onClick) h.clicks.set(text(children), onClick);
      const attrs = { ...rest };
      for (const k of ["variant", "size"]) delete attrs[k];
      if (asChild && isValidElement(children)) return cloneElement(children, attrs);
      return createElement("button", attrs, children as never);
    },
  };
});

import * as actions from "@/app/[lang]/(admin)/admin/attendance/actions";
import { GroupSessionsTab, TakeAttendanceButton } from "@/components/attendance/GroupSessionsTab";
import { StudentAttendanceTab } from "@/components/attendance/StudentAttendanceTab";
import { StudentProfile } from "@/components/students/StudentProfile";

const DICTS = { ar, en } as const;
const render = (el: ReactElement, locale: keyof typeof DICTS = "ar") =>
  renderToStaticMarkup(
    createElement(I18nProvider, { locale, t: DICTS[locale].client } as ComponentProps<typeof I18nProvider>, el),
  )
    .replace(/&#x27;/g, "'")
    .replace(/&amp;/g, "&");

const S1 = "11111111-1111-4111-8111-111111111111";
const S2 = "22222222-2222-4222-8222-222222222222";
const GROUP = "33333333-3333-4333-8333-333333333333";

const group = {
  level: { name: "تالتة ثانوي", nameEn: "Year 12" },
  subject: { name: "فيزياء", nameEn: "Physics" },
  teacher: { name: "أ. محمود", nameEn: "Mr Mahmoud" },
  startTime: "16:00",
  weekdays: [0, 2],
};

const history: StudentAttendance = {
  rows: [
    { sessionId: S1, date: "2026-12-12", groupId: GROUP, group, status: "late", guest: false },
    { sessionId: S2, date: "2026-12-07", groupId: GROUP, group, status: "present", guest: true },
  ],
  counts: { present: 1, late: 1, absent: 0, excused: 0 },
};

const sessions: GroupSessionRow[] = [
  { sessionId: S1, date: "2026-12-13", closed: false, present: 4, late: 1, absent: 0, excused: 0, guests: 0 },
  { sessionId: S2, date: "2026-12-06", closed: true, present: 7, late: 2, absent: 3, excused: 1, guests: 2 },
];

const flush = () => new Promise<void>((r) => setTimeout(r, 0));

beforeEach(() => {
  vi.clearAllMocks();
  h.clicks.clear();
  h.push = null;
});

describe("StudentAttendanceTab", () => {
  const a = ar.client.attendance;

  it("lists the rows newest first with the group, status and a guest badge, and the counts", () => {
    const html = render(createElement(StudentAttendanceTab, { history }));
    expect(html.indexOf("12 ديسمبر")).toBeLessThan(html.indexOf("7 ديسمبر"));
    expect(html).toContain("فيزياء");
    expect(html).toContain(a.status.late);
    expect(html).toContain(a.history.guest);
    expect(html.split(a.history.guest).length).toBe(2);
    // Counts: one present, one late, none absent or excused.
    const counts = /<dl[^>]*data-counts[^>]*>(.*?)<\/dl>/.exec(html)?.[1] ?? "";
    expect(counts.replace(/<[^>]+>/g, " ")).toMatch(new RegExp(`${a.status.present}\\s+1`));
    expect(counts.replace(/<[^>]+>/g, " ")).toMatch(new RegExp(`${a.status.absent}\\s+0`));
  });

  it("each row links to the session's register", () => {
    const html = render(createElement(StudentAttendanceTab, { history }));
    expect(html).toContain(`href="/ar/admin/attendance/${S1}"`);
    expect(html).toContain(`href="/ar/admin/attendance/${S2}"`);
    expect(render(createElement(StudentAttendanceTab, { history }), "en")).toContain(`href="/en/admin/attendance/${S1}"`);
  });

  it("says so when there is nothing yet", () => {
    const html = render(
      createElement(StudentAttendanceTab, {
        history: { rows: [], counts: { present: 0, late: 0, absent: 0, excused: 0 } },
      }),
    );
    expect(html).toContain(a.history.empty);
  });
});

describe("GroupSessionsTab", () => {
  const a = ar.client.attendance;

  it("lists sessions newest first with their counts and state; each links to its register", () => {
    const html = render(createElement(GroupSessionsTab, { sessions }));
    expect(html.indexOf("13 ديسمبر")).toBeLessThan(html.indexOf("6 ديسمبر"));
    expect(html).toContain(`href="/ar/admin/attendance/${S1}"`);
    expect(html).toContain(`href="/ar/admin/attendance/${S2}"`);
    expect(html).toContain(a.history.open);
    expect(html).toContain(a.history.closed);
    const second = html.slice(html.indexOf("6 ديسمبر"));
    for (const [label, n] of [
      [a.status.present, 7],
      [a.status.late, 2],
      [a.status.absent, 3],
      [a.status.excused, 1],
      [a.guests, 2],
    ] as const) {
      expect(second.replace(/<[^>]+>/g, " "), label).toMatch(new RegExp(`${label}\\s+${n}`));
    }
  });

  it("says so when the group has no sessions", () => {
    expect(render(createElement(GroupSessionsTab, { sessions: [] }))).toContain(a.history.sessionsEmpty);
  });
});

describe("TakeAttendanceButton", () => {
  it("is «خد الغياب»; it opens today's session and goes to the take screen", async () => {
    expect(ar.client.groups.takeAttendance).toBe("خد الغياب");
    vi.mocked(actions.openSessionAction).mockResolvedValue({ ok: true, data: { sessionId: S1 } });
    const pushed: string[] = [];
    h.push = (p) => pushed.push(p);
    const html = render(createElement(TakeAttendanceButton, { groupId: GROUP }));
    expect(html).toMatch(/<button[^>]*>خد الغياب<\/button>/);
    await h.clicks.get("خد الغياب")!();
    await flush();
    expect(actions.openSessionAction).toHaveBeenCalledWith(GROUP);
    expect(pushed).toEqual([`/ar/admin/attendance/${S1}`]);
  });
});

describe("StudentProfile's attendance tab", () => {
  const student: StudentDetail = {
    id: "s1",
    centerId: "c1",
    centerName: "ميامي",
    centerNameEn: "Miami",
    code: "M-000123",
    fullName: "يوسف أحمد علي",
    levelId: "l1",
    levelName: "تالتة ثانوي",
    levelNameEn: "Year 12",
    gender: "male",
    phone: null,
    school: null,
    address: null,
    notes: null,
    status: "active",
    deleted: false,
    createdAt: new Date("2026-12-01T10:00:00Z"),
    parent: { id: "p1", name: "أحمد علي", phone: "01012345678", phone2: null, siblings: [] },
    cards: [],
    enrollments: [],
    login: null,
    parentLogin: null,
  };
  const profile = (attendance: StudentAttendance | null) =>
    render(
      createElement(StudentProfile, {
        student,
        history: [],
        attendance,
        options: null,
        permissions: { edit: false, delete: false, parentsView: false, parentsEdit: false },
        showBranch: false,
      }),
    );
  const tabs = (html: string) =>
    [...html.matchAll(/<button[^>]*role="tab"[^>]*>(.*?)<\/button>/g)].map((m) => [
      m[1].replace(/<[^>]+>/g, ""),
      /\sdisabled=""/.test(m[0]),
    ]);
  const s = ar.client.students;

  it("with attendance.view: an enabled «الحضور» tab holding the history", () => {
    const html = profile(history);
    expect(tabs(html)).toContainEqual([s.tabAttendance, false]);
    expect(html).toContain(`href="/ar/admin/attendance/${S1}"`);
  });

  it("without it: no attendance tab at all", () => {
    const html = profile(null);
    expect(tabs(html).map(([label]) => label)).not.toContain(s.tabAttendance);
    expect(tabs(html).map(([label]) => label)).not.toContain(`${s.tabAttendance}${s.soon}`);
    expect(html).not.toContain("/admin/attendance/");
  });
});
