import { createElement, type ComponentProps } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { LinkedLogin } from "@/components/students/LinkedLogin";
import { StudentProfile, type ProfilePermissions } from "@/components/students/StudentProfile";
import { I18nProvider } from "@/i18n/I18nProvider";
import ar from "@/i18n/dictionaries/ar.json";
import en from "@/i18n/dictionaries/en.json";
import type { HistoryEntry, StudentDetail } from "@/server/students/student-reads";

// The components import server actions (database, session); a render test needs none of it.
vi.mock("server-only", () => ({}));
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
vi.mock("@/app/[lang]/(admin)/admin/cards/actions", () => ({
  getBatchPrintDataAction: vi.fn(),
  lookupCardAction: vi.fn(),
}));
vi.mock("@/app/[lang]/(admin)/admin/groups/[id]/roster-actions", () => ({
  enrollStudentAction: vi.fn(),
  endEnrollmentAction: vi.fn(),
  setEnrollmentFeeAction: vi.fn(),
}));

vi.mock("@/app/[lang]/(admin)/admin/payments/actions", () => ({
  studentMoneyAction: vi.fn(),
  voidPaymentAction: vi.fn(),
  waiveChargeAction: vi.fn(),
  adjustChargeAction: vi.fn(),
  refundCreditAction: vi.fn(),
}));

const DICTS = { ar, en } as const;

const group = {
  level: { name: "تالتة ثانوي", nameEn: "Year 12" },
  subject: { name: "رياضيات", nameEn: "Maths" },
  teacher: { name: "أحمد سمير", nameEn: "Ahmed Samir" },
  startTime: "16:00",
  weekdays: [6, 2],
};

const student = (over: Partial<StudentDetail> = {}): StudentDetail => ({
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
  school: "مدرسة النصر",
  address: null,
  notes: null,
  status: "active",
  deleted: false,
  createdAt: new Date("2026-12-01T10:00:00Z"),
  parent: {
    id: "p1",
    name: "أحمد علي",
    phone: "01012345678",
    phone2: null,
    siblings: [{ id: "s2", fullName: "مريم أحمد", code: "M-000124" }],
  },
  cards: [
    {
      code: "M-000099",
      status: "retired",
      retiredReason: "lost",
      assignedAt: new Date("2026-11-01T10:00:00Z"),
      retiredAt: new Date("2026-12-05T10:00:00Z"),
    },
    {
      code: "M-000123",
      status: "active",
      retiredReason: null,
      assignedAt: new Date("2026-12-05T10:00:00Z"),
      retiredAt: null,
    },
  ],
  enrollments: [
    {
      id: "e1",
      groupId: "g1",
      group,
      startDate: "2026-12-01",
      endDate: null,
      monthlyFeeOverride: null,
      groupFee: 25000,
    },
  ],
  login: { userId: "u1", username: "m000123", banned: false, deactivated: false },
  parentLogin: null,
  ...over,
});

const history: HistoryEntry[] = [
  {
    id: "h1",
    action: "student.card_replace",
    createdAt: new Date("2026-12-05T10:00:00Z"),
    actorName: "سارة",
    details: { from: "M-000099", to: "M-000123" },
    group: null,
  },
];

const ALL: ProfilePermissions = {
  edit: true,
  delete: true,
  parentsView: true,
  parentsEdit: true,
};
const VIEW_ONLY: ProfilePermissions = { edit: false, delete: false, parentsView: false, parentsEdit: false };

function render(locale: "ar" | "en", props: Partial<ComponentProps<typeof StudentProfile>> = {}) {
  return renderToStaticMarkup(
    createElement(
      I18nProvider,
      { locale, t: DICTS[locale].client } as ComponentProps<typeof I18nProvider>,
      createElement(StudentProfile, {
        student: student(),
        history,
        options: { levels: [{ id: "l1", name: "تالتة ثانوي", nameEn: "Year 12" }], groups: [] },
        permissions: ALL,
        showBranch: false,
        ...props,
      }),
    ),
  );
}

/** The tab buttons, as `[label html, disabled]`. */
function tabs(html: string): [string, boolean][] {
  return [...html.matchAll(/<button[^>]*role="tab"[^>]*>(.*?)<\/button>/g)].map((m) => [
    m[1],
    /\sdisabled=""/.test(m[0]),
  ]);
}

describe.each(["ar", "en"] as const)("StudentProfile (%s)", (locale) => {
  const t = DICTS[locale].client.students;

  it("StudentProfile shows the soon tabs disabled, IDs in <bdi>, and hides actions without permission", () => {
    const html = render(locale);
    const tabList = tabs(html);
    // No attendance or money passed (no attendance.view, no payments.view): neither tab.
    expect(tabList.map(([label]) => label.replace(/<[^>]+>/g, ""))).toEqual([
      t.tabDetails,
      t.tabGroups,
      t.tabCard,
      t.tabHistory,
      `${t.tabGrades}${t.soon}`,
    ]);
    expect(tabList.map(([, disabled]) => disabled)).toEqual([false, false, false, false, true]);
    const withBoth = tabs(
      render(locale, {
        attendance: { rows: [], counts: { present: 0, late: 0, absent: 0, excused: 0 } },
        payments: {
          money: { ledger: { charges: [], credit: 0, dueNow: 0, owes: 0 }, receipts: [], refunds: [] },
          rights: { add: false, edit: false, delete: false },
          chooseBranch: false,
        },
      }),
    );
    expect(withBoth.map(([label]) => label.replace(/<[^>]+>/g, ""))).toEqual([
      t.tabDetails,
      t.tabGroups,
      t.tabCard,
      t.tabHistory,
      t.tabAttendance,
      t.tabPayments,
      `${t.tabGrades}${t.soon}`,
    ]);
    expect(withBoth.map(([, disabled]) => disabled)).toEqual([false, false, false, false, false, false, true]);

    // User data in <bdi>: the name, the IDs (the header's, a sibling's, the cards'), the username.
    expect(html).toContain("<bdi>يوسف أحمد علي</bdi>");
    expect(html).toMatch(/<bdi[^>]*>M-000123<\/bdi>/);
    expect(html).toMatch(/<bdi[^>]*>M-000124<\/bdi>/);
    expect(html).toMatch(/<bdi[^>]*>M-000099<\/bdi>/);
    expect(html).toMatch(/<bdi[^>]*>m000123<\/bdi>/);
    expect(html).toMatch(/<bdi[^>]*>01012345678<\/bdi>/);
    // No ID in the page's text outside a <bdi> (attributes, like a button's label, aside).
    const text = html.replace(/<bdi[^>]*>[^<]*<\/bdi>/g, "").replace(/<[^>]*>/g, "");
    expect(text).not.toMatch(/M-0001\d\d/);

    const actions = DICTS[locale].client;
    for (const label of [t.edit, t.newCard, actions.cards.printCard, actions.logins.create, actions.logins.resetSubmit]) {
      expect(html, label).toContain(label);
    }
    expect(html).toContain(`aria-label="${t.moreActions}"`);

    const viewOnly = render(locale, { permissions: VIEW_ONLY, options: null });
    for (const label of [t.edit, t.newCard, actions.cards.printCard, actions.logins.create, actions.logins.resetSubmit]) {
      expect(viewOnly, label).not.toContain(label);
    }
    expect(viewOnly).not.toContain(`aria-label="${t.moreActions}"`);
    expect(viewOnly).not.toContain(DICTS[locale].client.groups.end);
    // Still readable: the card and the login.
    expect(viewOnly).toMatch(/<bdi[^>]*>m000123<\/bdi>/);
  });

  it("a deleted student shows the deleted badge and offers only restore in the menu", () => {
    const html = render(locale, { student: student({ deleted: true }) });
    expect(html).toContain(t.deletedStudent);
    expect(html).not.toContain(t.edit);
    expect(html).not.toContain(t.newCard);
  });
});

describe("LinkedLogin", () => {
  // English copy has apostrophes, which the markup escapes.
  const render = (props: ComponentProps<typeof LinkedLogin>) =>
    renderToStaticMarkup(
      createElement(
        I18nProvider,
        { locale: "en", t: en.client } as ComponentProps<typeof I18nProvider>,
        createElement(LinkedLogin, props),
      ),
    ).replace(/&#x27;/g, "'");
  const l = en.client.logins;

  it("no login: says so, and offers a password and «create» only to those who may", () => {
    const html = render({ kind: "parent", id: "p1", login: null, canManage: true });
    expect(html).toContain(l.none);
    expect(html).toContain('name="password"');
    expect(html).toContain(l.create);
    const readOnly = render({ kind: "parent", id: "p1", login: null, canManage: false });
    expect(readOnly).toContain(l.none);
    expect(readOnly).not.toContain('name="password"');
  });

  it("a deactivated login shows its username in <bdi> and «reactivate»; a blocked one says why", () => {
    const off = render({
      kind: "student",
      id: "s1",
      login: { userId: "u1", username: "m000123", banned: true, deactivated: true },
      canManage: true,
    });
    expect(off).toMatch(/<bdi[^>]*>m000123<\/bdi>/);
    expect(off).toContain(l.deactivated);
    expect(off).toContain(l.activate);
    const blocked = render({
      kind: "student",
      id: "s1",
      login: { userId: "u1", username: "m000123", banned: true, deactivated: false },
      canManage: true,
    });
    expect(blocked).toContain(l.blockedStudent);
    expect(blocked).toContain(l.deactivate);
  });
});

describe("the retired-card notice", () => {
  for (const locale of ["ar", "en"] as const) {
    it(`${locale}: shows the scanned retired code in a bdi, and nothing without one`, () => {
      const html = render(locale, { retiredCode: "M-000120" });
      expect(html).toContain("<bdi>M-000120</bdi>");
      expect(html).toContain(DICTS[locale].client.students.retiredCardNotice.split("{code}")[1].trim().slice(0, 6));
      expect(render(locale)).not.toContain("M-000120");
    });
  }
});
