import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { DashboardHome } from "@/components/dashboard/DashboardHome";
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
      studentCount: 5,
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

    it(`${locale}: shows the students count only with a count`, () => {
      expect(render(locale, { studentCount: 321 })).toContain(d.numbers.students);
      const without = render(locale, { studentCount: null });
      expect(without).not.toContain(d.numbers.students);
      expect(without).toContain(d.numbers.empty);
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
