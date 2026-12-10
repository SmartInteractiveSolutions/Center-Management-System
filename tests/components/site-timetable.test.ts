import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  Timetable,
  TimetableBranches,
  timetableLevels,
  timetableSubjects,
} from "@/components/site/Timetable";
import type { Locale } from "@/i18n/config";
import ar from "@/i18n/dictionaries/ar.json";
import en from "@/i18n/dictionaries/en.json";
import type { SiteBranch, SiteGroup } from "@/server/site/types";

const DICTS = { ar, en } as const;

const SEC1 = { id: "l-sec1", name: "أولى ثانوي", nameEn: "Secondary 1", sortOrder: 1 };
const SEC2 = { id: "l-sec2", name: "تانية ثانوي", nameEn: null, sortOrder: 2 };
const MATH = { id: "s-math", name: "رياضيات", nameEn: "Maths" };
const PHYS = { id: "s-phys", name: "فيزياء", nameEn: null };
const CHEM = { id: "s-chem", name: "كيمياء", nameEn: "Chemistry" };

function group(over: Partial<SiteGroup> = {}): SiteGroup {
  return {
    id: "g1",
    level: SEC1,
    subject: MATH,
    teacher: { name: "أحمد سمير", nameEn: "Ahmed Samir" },
    // Saturday and Wednesday, 4:00–5:30 pm: sample group A.
    weekdays: [6, 3],
    startTime: "16:00",
    endTime: "17:30",
    ...over,
  };
}

type Filters = { levelId: string | null; subjectId: string | null };
const NONE: Filters = { levelId: null, subjectId: null };

function render(groups: SiteGroup[], locale: Locale, filters: Filters = NONE): string {
  return renderToStaticMarkup(
    createElement(Timetable, { groups, filters, locale, t: DICTS[locale].site.timetable }),
  );
}

/** React escapes `'` in text as `&#x27;`. */
const text = (s: string) => s.replace(/'/g, "&#x27;");

/** The text inside each `<th>` of the first table. */
function headers(html: string): string[] {
  const table = /<table\b[\s\S]*?<\/table>/.exec(html)?.[0] ?? "";
  return [...table.matchAll(/<th\b[^>]*>([\s\S]*?)<\/th>/g)].map((m) => m[1]);
}

describe("Timetable", () => {
  it("has exactly five column headers: subject, level, teacher, days and time", () => {
    for (const locale of ["ar", "en"] as const) {
      const t = DICTS[locale].site.timetable;
      expect(headers(render([group()], locale))).toEqual([
        t.subject,
        t.level,
        t.teacher,
        t.days,
        t.time,
      ]);
    }
  });

  it("never renders a fee, a room or a money amount, even when a row carries them", () => {
    const leaky = { ...group(), monthlyFee: 600, room: { name: "Room 3" }, roomId: "r1" } as SiteGroup;
    for (const locale of ["ar", "en"] as const) {
      const html = render([leaky], locale);
      expect(html).not.toContain("monthlyFee");
      expect(html).not.toMatch(/room/i);
      expect(html).not.toContain("600");
      expect(html).not.toContain("ج.م");
      expect(html).not.toContain("EGP");
    }
  });

  it("shows the days in week order and the time range, with digits 0–9", () => {
    const enHtml = render([group()], "en");
    expect(enHtml).toContain("Saturday, Wednesday");
    expect(enHtml).toContain("4:00 pm – 5:30 pm");
    const arHtml = render([group()], "ar");
    expect(arHtml).toContain("السبت، الأربعاء");
    expect(arHtml).toContain("4:00 م – 5:30 م");
    for (const html of [enHtml, arHtml]) expect(html).not.toMatch(/[٠-٩]/);
  });

  it("leaves the teacher empty for a group whose teacher is hidden", () => {
    for (const locale of ["ar", "en"] as const) {
      const html = render([group({ teacher: null })], locale);
      expect(html).not.toContain("Ahmed Samir");
      expect(html).not.toContain("أحمد سمير");
      // The third cell of the row is there, and empty.
      const row = /<tbody>[\s\S]*?<tr\b[^>]*>([\s\S]*?)<\/tr>/.exec(html)?.[1] ?? "";
      const cells = [...row.matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/g)].map((m) => m[1]);
      expect(cells).toHaveLength(5);
      expect(cells[2]).toBe("");
    }
  });

  it("shows every field of a group again as a stacked card for phones", () => {
    const html = render([group()], "en");
    const card = /<li\b[\s\S]*?<\/li>/.exec(html)?.[0] ?? "";
    const t = en.site.timetable;
    for (const label of [t.subject, t.level, t.teacher, t.days, t.time]) {
      expect(card).toContain(`<dt`);
      expect(card).toContain(`>${label}</dt>`);
    }
    for (const value of ["Maths", "Secondary 1", "Ahmed Samir", "Saturday, Wednesday", "4:00 pm – 5:30 pm"]) {
      expect(card).toContain(value);
    }
  });

  it("groups the rows under each level's name, in the order given", () => {
    const html = render(
      [
        group(),
        group({ id: "g2", subject: PHYS }),
        group({ id: "g3", level: SEC2, subject: CHEM, teacher: { name: "منى علي", nameEn: "Mona Ali" } }),
      ],
      "en",
    );
    expect(html.match(/<h2/g)).toHaveLength(2);
    expect(html).toMatch(/<h2[^>]*><span dir="auto">Secondary 1<\/span><\/h2>/);
    // Arabic-only data shows as typed, inside dir="auto".
    expect(html).toMatch(/<h2[^>]*><span dir="auto">تانية ثانوي<\/span><\/h2>/);
    expect(html.indexOf("Secondary 1")).toBeLessThan(html.indexOf("Maths"));
    expect(html.indexOf("Maths")).toBeLessThan(html.indexOf("فيزياء"));
    expect(html.indexOf("فيزياء")).toBeLessThan(html.indexOf("تانية ثانوي"));
    expect(html.indexOf("تانية ثانوي")).toBeLessThan(html.indexOf("Mona Ali"));
    // dir="auto" sits on inline spans only.
    expect(html).not.toMatch(/<(h[1-6]|p|li|section|div|table|tr|td|th|dd|dt)[^>]*\sdir=/);
  });

  it("narrows the rows to the chosen level, and to the chosen subject", () => {
    const groups = [
      group(),
      group({ id: "g2", subject: PHYS, teacher: { name: "سارة حسن", nameEn: "Sara Hassan" } }),
      group({ id: "g3", level: SEC2, subject: CHEM, teacher: { name: "منى علي", nameEn: "Mona Ali" } }),
    ];
    const byLevel = render(groups, "en", { levelId: SEC2.id, subjectId: null });
    expect(byLevel).toContain("Mona Ali");
    expect(byLevel).not.toContain("Ahmed Samir");
    expect(byLevel).not.toContain("Sara Hassan");
    expect(byLevel).not.toContain("Secondary 1");

    const bySubject = render(groups, "en", { levelId: SEC1.id, subjectId: PHYS.id });
    expect(bySubject).toContain("Sara Hassan");
    expect(bySubject).not.toContain("Ahmed Samir");
    expect(bySubject).not.toContain("Mona Ali");
  });

  it("renders the empty message when the branch has no groups at all", () => {
    for (const locale of ["ar", "en"] as const) {
      const t = DICTS[locale].site.timetable;
      const html = render([], locale);
      expect(html).toContain(text(t.empty));
      expect(html).not.toContain(text(t.noMatches));
      expect(html).not.toContain("<table");
      // Filters on an empty branch still say the branch has nothing yet.
      const filtered = render([], locale, { levelId: SEC2.id, subjectId: PHYS.id });
      expect(filtered).toContain(text(t.empty));
      expect(filtered).not.toContain(text(t.noMatches));
    }
  });

  it("says no group matches when the chosen level and subject together match none", () => {
    const groups = [group(), group({ id: "g2", level: SEC2, subject: CHEM })];
    for (const locale of ["ar", "en"] as const) {
      const t = DICTS[locale].site.timetable;
      // Each filter alone matches a group; together they match none.
      for (const filters of [
        { levelId: SEC2.id, subjectId: MATH.id },
        { levelId: SEC1.id, subjectId: CHEM.id },
        { levelId: null, subjectId: PHYS.id },
      ]) {
        const html = render(groups, locale, filters);
        expect(html).toContain(text(t.noMatches));
        expect(html).not.toContain(text(t.empty));
        expect(html).not.toContain("<table");
      }
    }
  });
});

describe("timetableLevels and timetableSubjects", () => {
  const groups = [
    group({ subject: PHYS }),
    group({ id: "g2", subject: MATH }),
    group({ id: "g3", level: SEC2, subject: CHEM }),
    group({ id: "g4", level: SEC2, subject: MATH }),
  ];

  it("lists the distinct levels in the order the groups come in", () => {
    expect(timetableLevels(groups).map((l) => l.id)).toEqual([SEC1.id, SEC2.id]);
    expect(timetableLevels([])).toEqual([]);
  });

  it("lists the distinct subjects, sorted by the name shown in the language", () => {
    expect(timetableSubjects(groups, "en").map((s) => s.id)).toEqual([CHEM.id, MATH.id, PHYS.id]);
    expect(timetableSubjects(groups, "ar").map((s) => s.id)).toEqual([MATH.id, PHYS.id, CHEM.id]);
  });
});

describe("TimetableBranches", () => {
  const MIAMI: SiteBranch = {
    id: "b1",
    code: "miami",
    name: "فرع ميامي",
    nameEn: "Miami branch",
    address: null,
    addressEn: null,
    mapUrl: null,
    phones: null,
  };
  const NASR: SiteBranch = { ...MIAMI, id: "b2", code: "nasr & co", name: "فرع مدينة نصر", nameEn: null };

  function renderBranches(locale: Locale, current: string | null): string {
    return renderToStaticMarkup(
      createElement(TimetableBranches, {
        branches: [MIAMI, NASR],
        current,
        action: `/${locale}/timetable`,
        locale,
        t: DICTS[locale].site.timetable,
      }),
    );
  }

  it("asks to pick a branch and links every branch to ?branch=<code>", () => {
    for (const locale of ["ar", "en"] as const) {
      const html = renderBranches(locale, null);
      expect(html).toContain(text(DICTS[locale].site.timetable.pickBranch));
      expect(html).toContain(`href="/${locale}/timetable?branch=miami"`);
      expect(html).toContain(`href="/${locale}/timetable?branch=nasr%20%26%20co"`);
      expect(html).not.toContain("aria-current");
    }
    const en = renderBranches("en", null);
    expect(en).toMatch(/<span dir="auto">Miami branch<\/span>/);
    expect(en).toMatch(/<span dir="auto">فرع مدينة نصر<\/span>/);
  });

  it("marks the chosen branch and drops the prompt once one is chosen", () => {
    const html = renderBranches("en", "miami");
    expect(html).not.toContain(text(en.site.timetable.pickBranch));
    expect(html).toMatch(/<a[^>]*href="\/en\/timetable\?branch=miami"[^>]*aria-current="page"|<a[^>]*aria-current="page"[^>]*href="\/en\/timetable\?branch=miami"/);
    expect(html.match(/aria-current/g)).toHaveLength(1);
  });

  it("renders the empty message when there are no branches", () => {
    const html = renderToStaticMarkup(
      createElement(TimetableBranches, {
        branches: [],
        current: null,
        action: "/en/timetable",
        locale: "en",
        t: en.site.timetable,
      }),
    );
    expect(html).toContain(text(en.site.timetable.empty));
    expect(html).not.toContain(text(en.site.timetable.pickBranch));
  });
});
