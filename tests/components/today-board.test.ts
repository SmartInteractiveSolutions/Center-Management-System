import { createElement, type ComponentProps } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { TodayBoard } from "@/components/attendance/TodayBoard";
import ar from "@/i18n/dictionaries/ar.json";
import { I18nProvider } from "@/i18n/I18nProvider";
import type { BoardGroup, TodayBoard as TodayBoardData } from "@/server/attendance/board";

// The board imports server actions (database, session); a render test needs none of it.
vi.mock("server-only", () => ({}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }) }));
vi.mock("@/app/[lang]/(admin)/admin/attendance/actions", () => ({ openSessionAction: vi.fn() }));

const a = ar.client.attendance;

const group = (id: string, over: Partial<BoardGroup> = {}): BoardGroup => ({
  groupId: id,
  level: { name: `مستوى ${id}`, nameEn: null },
  subject: { name: "فيزياء", nameEn: "Physics" },
  teacher: { name: "أ. محمود", nameEn: null },
  startTime: "16:00",
  weekdays: [0],
  endTime: "17:30",
  roomName: "قاعة 1",
  pausedThisMonth: false,
  session: null,
  ...over,
});

const render = (board: TodayBoardData, canAdd = true) =>
  renderToStaticMarkup(
    createElement(
      I18nProvider,
      { locale: "ar", t: ar.client } as ComponentProps<typeof I18nProvider>,
      createElement(TodayBoard, { board, canAdd }),
    ),
  );

const button = (html: string, label: string) => new RegExp(`<button[^>]*>${label}</button>`).test(html);

describe("TodayBoard", () => {
  it("puts the group on now first, then today's, and folds the others under «مجموعات تانية»", () => {
    const now = group("A");
    const html = render({ date: "2026-12-14", onNow: now, today: [now, group("B")], others: [group("C")] });
    expect(a.others).toBe("مجموعات تانية");
    const at = (s: string) => html.indexOf(s);
    expect(at(a.onNow)).toBeLessThan(at("مستوى A"));
    expect(at("مستوى A")).toBeLessThan(at(a.today));
    expect(at(a.today)).toBeLessThan(at("مستوى B"));
    // A is shown once, at the top.
    expect(html.split("مستوى A").length).toBe(2);
    expect(html).toMatch(new RegExp(`<details[^>]*><summary[^>]*>${a.others}`));
    expect(html).not.toMatch(/<details[^>]*open/);
    expect(html.indexOf("مستوى C")).toBeGreaterThan(html.indexOf("<details"));
  });

  it("«ابدأ الحصة» before a session, «كمّل الحصة» while open, a link once closed", () => {
    expect([a.start, a.continue]).toEqual(["ابدأ الحصة", "كمّل الحصة"]);
    const open = { id: "s1", closed: false, present: 3, absent: 0, roster: 10 };
    const closed = { id: "s2", closed: true, present: 8, absent: 2, roster: 10 };
    const html = render({
      date: "2026-12-14",
      onNow: null,
      today: [group("A"), group("B", { session: open }), group("C", { session: closed })],
      others: [],
    });
    expect(button(html, a.start)).toBe(true);
    expect(button(html, a.continue)).toBe(true);
    expect(html).toContain('href="/ar/admin/attendance/s2"');
    expect(html).toContain("حاضر 3 من 10");
    expect(html).toContain("حاضر 8 · غايب 2");
    expect(html).toContain(a.notStarted);
  });

  it("without attendance.add: no start buttons, a link to an existing session's register", () => {
    const html = render(
      {
        date: "2026-12-14",
        onNow: null,
        today: [group("A"), group("B", { session: { id: "s1", closed: false, present: 1, absent: 0, roster: 2 } })],
        others: [],
      },
      false,
    );
    expect(button(html, a.start)).toBe(false);
    expect(button(html, a.continue)).toBe(false);
    expect(html).toContain('href="/ar/admin/attendance/s1"');
  });

  it("notes a group paused this month, and says when no group meets today", () => {
    expect(render({ date: "2026-12-14", onNow: null, today: [group("A", { pausedThisMonth: true })], others: [] })).toContain(
      a.paused,
    );
    expect(render({ date: "2026-12-14", onNow: null, today: [], others: [group("C")] })).toContain(a.todayEmpty);
  });
});
