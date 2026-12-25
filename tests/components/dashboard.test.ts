import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { dashboardAccess } from "@/components/dashboard/access";
import { DashboardHome } from "@/components/dashboard/DashboardHome";
import type { Permission } from "@/lib/permissions";
import ar from "@/i18n/dictionaries/ar.json";
import en from "@/i18n/dictionaries/en.json";
import type { Dictionary } from "@/i18n/get-dictionary";
import type { TodaySession } from "@/server/setup/today";

const DICTS = { ar, en } as const;

const session = (over: Partial<TodaySession> = {}): TodaySession => ({
  groupId: "g1",
  level: { name: "تالتة ثانوي", nameEn: "Year 12" },
  subject: { name: "رياضيات", nameEn: "Maths" },
  teacher: { name: "أحمد", nameEn: "Ahmed" },
  room: { name: "قاعة 1", capacity: 20 },
  startTime: "16:00",
  endTime: "17:00",
  enrolled: 12,
  ...over,
});

function render(locale: "ar" | "en", over: Partial<Parameters<typeof DashboardHome>[0]> = {}) {
  return renderToStaticMarkup(
    createElement(DashboardHome, {
      name: "Sara",
      scopeName: "Miami",
      dict: DICTS[locale] as unknown as Dictionary,
      locale,
      sessions: [],
      hasRooms: true,
      showRooms: true,
      showSessions: true,
      showPayments: true,
      showBranch: false,
      studentCount: 5,
      figures: { attendedToday: null, collectedToday: null, owed: null, recent: null },
      ...over,
    }),
  );
}

describe("Dashboard", () => {
  for (const locale of ["ar", "en"] as const) {
    const d = DICTS[locale].dashboard;

    it(`${locale}: hides the rooms card from staff without groups.view or rooms.view`, () => {
      expect(render(locale, { showRooms: false })).not.toContain(d.rooms.title);
      expect(render(locale, { showRooms: true })).toContain(d.rooms.title);
    });

    it(`${locale}: a rooms.view-only actor's card shows room, time and counts, not the subject`, () => {
      const html = render(locale, { sessions: [session({ level: null, subject: null, teacher: null })], showSessions: false });
      expect(html).toContain(d.rooms.title);
      expect(html).not.toContain(d.sessions.title);
      expect(html).not.toContain(locale === "ar" ? "رياضيات" : "Maths");
      expect(html).toMatch(/12\/20|١٢\/٢٠/);
      expect(html).toContain("قاعة 1");
    });

    it(`${locale}: shows the students count only with a count`, () => {
      expect(render(locale, { studentCount: 321 })).toContain(d.numbers.students);
      const without = render(locale, { studentCount: null });
      expect(without).not.toContain(d.numbers.students);
      expect(without).toContain(d.numbers.empty);
    });

    it(`${locale}: shows today's attendance and money, and leaves out what the actor may not see`, () => {
      const figures = { attendedToday: 17, collectedToday: 125_000, owed: null, recent: null };
      const html = render(locale, { figures });
      expect(html).toContain(d.numbers.attended);
      expect(html).toContain(">17<");
      expect(html).toContain("1,250");
      expect(html).not.toContain(d.numbers.owed);
    });

    it(`${locale}: lists the latest receipts, and hides the card without payments.view`, () => {
      const recent = [
        { paymentId: "p1", receiptNo: 4, studentName: "سلمى", amount: 6000, receivedAt: "2026-12-14T08:00:00.000Z", branchName: "ميامي", branchNameEn: "Miami" },
      ];
      const figures = { attendedToday: null, collectedToday: 0, owed: 0, recent };
      const html = render(locale, { figures });
      expect(html).toContain("سلمى");
      expect(html).not.toContain(d.payments.empty);
      expect(html).not.toContain(locale === "ar" ? "ميامي" : ">Miami<");
      expect(render(locale, { figures, showBranch: true })).toContain(locale === "ar" ? "ميامي" : "Miami");
      expect(render(locale, { figures: { ...figures, recent: [] } })).toContain(d.payments.empty);
      expect(render(locale, { showPayments: false })).not.toContain(d.payments.title);
    });

    it(`${locale}: the rooms card shows enrolled/capacity, with a warning above capacity`, () => {
      const ok = render(locale, { sessions: [session()] });
      expect(ok).not.toContain(d.rooms.over);
      expect(ok).toMatch(/12\/20|١٢\/٢٠/);
      const over = render(locale, { sessions: [session({ enrolled: 25 })] });
      expect(over).toContain(d.rooms.over);
    });
  }
});

describe("dashboardAccess", () => {
  const staff = (...permissions: Permission[]) => ({ role: "staff" as const, permissions: new Set(permissions) });

  it("opens the rooms card for groups.view or rooms.view, and the sessions card for groups.view only", () => {
    expect(dashboardAccess(staff())).toEqual({ showRooms: false, showSessions: false, showStudents: false, showPayments: false });
    expect(dashboardAccess(staff("rooms.view"))).toEqual({ showRooms: true, showSessions: false, showStudents: false, showPayments: false });
    expect(dashboardAccess(staff("groups.view"))).toEqual({ showRooms: true, showSessions: true, showStudents: false, showPayments: false });
    expect(dashboardAccess(staff("groups.view", "rooms.view", "students.view"))).toEqual({
      showRooms: true,
      showSessions: true,
      showStudents: true,
      showPayments: false,
    });
    expect(dashboardAccess(staff("payments.view")).showPayments).toBe(true);
    expect(dashboardAccess(staff("students.view")).showStudents).toBe(true);
    expect(dashboardAccess({ role: "manager", permissions: new Set() })).toEqual({
      showRooms: true,
      showSessions: true,
      showStudents: true,
      showPayments: true,
    });
  });
});
