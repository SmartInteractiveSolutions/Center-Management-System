import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { FilterBar, FilterResults, filterHref, type FilterField } from "@/components/site/FilterBar";
import { TeacherGrid, branchSubjects } from "@/components/site/TeacherGrid";
import type { Locale } from "@/i18n/config";
import ar from "@/i18n/dictionaries/ar.json";
import en from "@/i18n/dictionaries/en.json";
import type { SiteBranch, SiteTeacher } from "@/server/site/types";

// FilterBar navigates with the app router, which a static render doesn't mount.
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn() }) }));

const DICTS = { ar, en } as const;

const MATH = { id: "s-math", name: "رياضيات", nameEn: "Maths" };
const PHYS = { id: "s-phys", name: "فيزياء", nameEn: null };
const CHEM = { id: "s-chem", name: "كيمياء", nameEn: "Chemistry" };

function branch(over: Partial<SiteBranch> = {}): SiteBranch {
  return {
    id: "b1",
    code: "miami",
    name: "فرع ميامي",
    nameEn: "Miami branch",
    address: null,
    addressEn: null,
    mapUrl: null,
    phones: null,
    ...over,
  };
}

function teacher(over: Partial<SiteTeacher> = {}): SiteTeacher {
  return {
    id: "t1",
    branchId: "b1",
    name: "أحمد سمير",
    nameEn: "Ahmed Samir",
    bio: "مدرس رياضيات للثانوية العامة",
    bioEn: "Secondary school maths teacher",
    photoVersion: 1765000000000,
    subjects: [MATH],
    ...over,
  };
}

const MIAMI = branch();
const NASR = branch({ id: "b2", code: "nasr", name: "فرع مدينة نصر", nameEn: null });

type Filters = { branch: SiteBranch | null; subjectId: string | null };
const NONE: Filters = { branch: null, subjectId: null };

function render(
  teachers: SiteTeacher[],
  locale: Locale,
  filters: Filters = NONE,
  branches: SiteBranch[] = [MIAMI, NASR],
): string {
  return renderToStaticMarkup(
    createElement(TeacherGrid, { teachers, branches, filters, locale, t: DICTS[locale].site.teachers }),
  );
}

/** React escapes `'` in text as `&#x27;`. */
const text = (s: string) => s.replace(/'/g, "&#x27;");
const amp = (s: string) => s.replace(/&/g, "&amp;");

describe("TeacherGrid", () => {
  it("never renders a phone, even when a row carries one", () => {
    const withPhone = { ...teacher(), phone: "01012345678" } as SiteTeacher;
    for (const locale of ["ar", "en"] as const) {
      const html = render([withPhone], locale);
      expect(html).not.toContain("phone");
      expect(html).not.toContain("01012345678");
    }
  });

  it("shows the photo from the public photo route, lazily, with empty alt (decorative)", () => {
    const html = render([teacher()], "en");
    const img = /<img\b[^>]*>/.exec(html)?.[0] ?? "";
    expect(img).toMatch(/src="\/api\/site\/teacher-photos\/t1\?v=1765000000000"/);
    expect(img).toContain('alt=""');
    expect(img).toContain('loading="lazy"');
    expect(img).toMatch(/width="\d+"/);
    expect(img).toMatch(/height="\d+"/);
    expect(html).not.toContain("/api/teacher-photos/");
  });

  it("renders the initial-letter placeholder, labelled, and no <img> for a teacher without a photo", () => {
    for (const locale of ["ar", "en"] as const) {
      const html = render([teacher({ photoVersion: null })], locale);
      expect(html).not.toContain("<img");
      expect(html).toContain(`aria-label="${text(DICTS[locale].site.teachers.noPhoto)}"`);
    }
    expect(render([teacher({ photoVersion: null })], "ar")).toMatch(/>أ</);
    expect(render([teacher({ photoVersion: null })], "en")).toMatch(/>A</);
  });

  it("falls back to the Arabic bio and name in English, as typed, inside dir=auto", () => {
    const html = render([teacher({ nameEn: null, bioEn: null })], "en");
    expect(html).toMatch(/<[a-z]+[^>]*dir="auto"[^>]*>مدرس رياضيات للثانوية العامة<\//);
    expect(html).toMatch(/<[a-z]+[^>]*dir="auto"[^>]*>أحمد سمير<\//);
    // dir="auto" sits on inline spans, never on the headings or paragraphs.
    expect(html).not.toMatch(/<(h[1-6]|p|li|section|div)[^>]*\sdir=/);
  });

  it("falls back to the Arabic bio when bioEn is blank", () => {
    const html = render([teacher({ bioEn: "  " })], "en");
    expect(html).toMatch(/dir="auto"[^>]*>مدرس رياضيات للثانوية العامة</);
  });

  it("shows the English bio in English and the Arabic bio in Arabic", () => {
    const enHtml = render([teacher()], "en");
    expect(enHtml).toMatch(/dir="auto"[^>]*>Secondary school maths teacher</);
    expect(enHtml).not.toContain("مدرس رياضيات");
    const arHtml = render([teacher()], "ar");
    expect(arHtml).toMatch(/dir="auto"[^>]*>مدرس رياضيات للثانوية العامة</);
    expect(arHtml).not.toContain("Secondary school");
  });

  it("joins the subjects with the language's list separator", () => {
    const t = teacher({ subjects: [MATH, PHYS] });
    expect(render([t], "ar")).toContain("رياضيات، فيزياء");
    expect(render([t], "en")).toContain("Maths, فيزياء");
  });

  it("groups the teachers under each branch's name when no branch is chosen", () => {
    const html = render(
      [teacher(), teacher({ id: "t2", branchId: "b2", name: "منى علي", nameEn: "Mona Ali" })],
      "en",
    );
    expect(html.match(/<h2/g)).toHaveLength(2);
    expect(html).toMatch(/<h2[^>]*><span dir="auto">Miami branch<\/span><\/h2>/);
    expect(html).toMatch(/<h2[^>]*><span dir="auto">فرع مدينة نصر<\/span><\/h2>/);
    expect(html.indexOf("Miami branch")).toBeLessThan(html.indexOf("Ahmed Samir"));
    expect(html.indexOf("Ahmed Samir")).toBeLessThan(html.indexOf("فرع مدينة نصر"));
    expect(html.indexOf("فرع مدينة نصر")).toBeLessThan(html.indexOf("Mona Ali"));
  });

  it("leaves out a branch with no visible teachers", () => {
    const html = render([teacher()], "en");
    expect(html).toContain("Miami branch");
    expect(html).not.toContain("فرع مدينة نصر");
  });

  it("shows only the chosen branch's teachers", () => {
    const html = render(
      [teacher(), teacher({ id: "t2", branchId: "b2", name: "منى علي", nameEn: "Mona Ali" })],
      "en",
      { branch: NASR, subjectId: null },
    );
    expect(html).toContain("Mona Ali");
    expect(html).not.toContain("Ahmed Samir");
  });

  it("filtering by a branch and a subject shows only the matching teacher", () => {
    const teachers = [
      teacher(),
      teacher({ id: "t2", name: "سارة حسن", nameEn: "Sara Hassan", subjects: [PHYS, CHEM] }),
      teacher({ id: "t3", branchId: "b2", name: "منى علي", nameEn: "Mona Ali", subjects: [PHYS] }),
    ];
    const html = render(teachers, "en", { branch: MIAMI, subjectId: PHYS.id });
    expect(html).toContain("Sara Hassan");
    expect(html).not.toContain("Ahmed Samir");
    expect(html).not.toContain("Mona Ali");
  });

  it("renders the empty message when nothing matches, or there is nothing at all", () => {
    for (const locale of ["ar", "en"] as const) {
      const empty = text(DICTS[locale].site.teachers.empty);
      expect(render([], locale)).toContain(empty);
      expect(render([teacher()], locale, { branch: NASR, subjectId: null })).toContain(empty);
      expect(render([teacher()], locale, { branch: MIAMI, subjectId: CHEM.id })).toContain(empty);
      expect(render([], locale)).not.toContain("<li");
    }
  });
});

describe("branchSubjects", () => {
  it("lists the distinct subjects of one branch's teachers, sorted by their shown name", () => {
    const teachers = [
      teacher({ subjects: [PHYS, MATH] }),
      teacher({ id: "t2", subjects: [MATH] }),
      teacher({ id: "t3", branchId: "b2", subjects: [CHEM] }),
    ];
    expect(branchSubjects(teachers, "b1", "ar").map((s) => s.id)).toEqual([MATH.id, PHYS.id]);
    expect(branchSubjects(teachers, "b2", "en").map((s) => s.id)).toEqual([CHEM.id]);
    expect(branchSubjects(teachers, "nope", "en")).toEqual([]);
  });
});

describe("FilterBar", () => {
  const fields: FilterField[] = [
    {
      name: "branch",
      label: en.site.teachers.branch,
      value: "nasr",
      allLabel: en.site.teachers.allBranches,
      options: [
        { value: "miami", label: "Miami branch" },
        { value: "nasr", label: "فرع مدينة نصر" },
      ],
    },
    {
      name: "subject",
      label: en.site.teachers.subject,
      value: "",
      allLabel: en.site.teachers.allSubjects,
      options: [{ value: "s-math", label: "Maths & more" }],
    },
  ];

  function renderBar(hidden?: { name: string; value: string }[]): string {
    return renderToStaticMarkup(
      createElement(FilterBar, { action: "/en/teachers", fields, hidden, t: { filter: en.site.teachers.filter } }),
    );
  }

  it("is a GET form to the page, so it works without JavaScript", () => {
    const html = renderBar();
    const form = /<form\b[^>]*>/.exec(html)?.[0] ?? "";
    expect(form).toContain('action="/en/teachers"');
    expect(form).not.toMatch(/method="post"/i);
    expect(html).toMatch(/<button[^>]*type="submit"[^>]*>[^<]*Show/);
  });

  it("labels every select, and leads it with the 'all' option", () => {
    const html = renderBar();
    for (const f of fields) {
      const id = new RegExp(`<select[^>]*id="([^"]+)"[^>]*name="${f.name}"|<select[^>]*name="${f.name}"[^>]*id="([^"]+)"`).exec(html);
      const selectId = id?.[1] ?? id?.[2];
      expect(selectId).toBeTruthy();
      expect(html).toContain(`<label for="${selectId}"`);
      expect(html).toContain(`>${f.label}</`);
    }
    expect(html).toMatch(/<select[^>]*name="branch"[^>]*><option value="">All branches<\/option>/);
    expect(html).toMatch(/<select[^>]*name="subject"[^>]*><option value="" selected="">All subjects<\/option>/);
  });

  it("marks the current value as selected and escapes option labels", () => {
    const html = renderBar();
    expect(html).toMatch(/<option value="nasr" selected="">فرع مدينة نصر<\/option>/);
    expect(html).not.toMatch(/<option value="miami" selected/);
    expect(html).toContain(amp("Maths & more"));
  });

  it("carries hidden fields along", () => {
    const html = renderBar([{ name: "branch", value: "miami" }]);
    expect(html).toMatch(/<input type="hidden" name="branch" value="miami"\/>/);
  });

  it("puts the results it drives after the form, in a region that isn't busy at rest", () => {
    const html = renderToStaticMarkup(
      createElement(
        FilterBar,
        { action: "/en/teachers", fields, t: { filter: en.site.teachers.filter } },
        createElement("p", null, "the results"),
      ),
    );
    expect(html.indexOf("</form>")).toBeLessThan(html.indexOf("the results"));
    expect(html).toMatch(/<div[^>]*><p>the results<\/p><\/div>/);
    expect(html).not.toContain('aria-busy="');
  });
});

describe("FilterResults", () => {
  function renderResults(pending: boolean): string {
    return renderToStaticMarkup(createElement(FilterResults, { pending }, "the results"));
  }

  it("marks the results busy and dims them while a filter navigation is in flight", () => {
    const busy = /<div[^>]*>/.exec(renderResults(true))?.[0] ?? "";
    expect(busy).toContain('aria-busy="true"');
    expect(busy).toContain("aria-busy:opacity-");
    // The fade is an animation, so it only runs for visitors who allow motion.
    expect(busy).toMatch(/motion-safe:transition-opacity/);
    expect(busy).not.toMatch(/(?<!motion-safe:)transition/);
  });

  it("is not busy at rest", () => {
    expect(renderResults(false)).not.toContain('aria-busy="');
    expect(renderResults(false)).toContain("the results");
  });
});

describe("filterHref", () => {
  const branchThenSubject: FilterField[] = [
    { name: "branch", label: "", value: "miami", allLabel: "", options: [], clears: ["subject"] },
    { name: "subject", label: "", value: "s-math", allLabel: "", options: [] },
  ];

  it("leaves out empty params", () => {
    expect(filterHref("/en/teachers", [["branch", "miami"], ["subject", ""]], branchThenSubject)).toBe(
      "/en/teachers?branch=miami",
    );
    expect(filterHref("/en/teachers", [["branch", ""], ["subject", ""]], branchThenSubject)).toBe(
      "/en/teachers",
    );
  });

  it("keeps the dependent params while the field they depend on is unchanged", () => {
    expect(
      filterHref("/en/teachers", [["branch", "miami"], ["subject", "s-phys"]], branchThenSubject),
    ).toBe("/en/teachers?branch=miami&subject=s-phys");
  });

  it("drops the dependent params when the field they depend on changes", () => {
    expect(
      filterHref("/en/teachers", [["branch", "nasr"], ["subject", "s-math"]], branchThenSubject),
    ).toBe("/en/teachers?branch=nasr");
    expect(filterHref("/en/teachers", [["branch", ""], ["subject", "s-math"]], branchThenSubject)).toBe(
      "/en/teachers",
    );
  });

  it("carries hidden params along and encodes every value", () => {
    const fields: FilterField[] = [
      { name: "level", label: "", value: "", allLabel: "", options: [] },
      { name: "subject", label: "", value: "", allLabel: "", options: [] },
    ];
    expect(
      filterHref("/ar/timetable", [["branch", "nasr & co"], ["level", "l 1"], ["subject", ""]], fields),
    ).toBe("/ar/timetable?branch=nasr+%26+co&level=l+1");
  });

  it("ignores anything that isn't a string, such as a file", () => {
    const file = new File(["x"], "x.txt");
    expect(filterHref("/en/teachers", [["branch", "miami"], ["photo", file]], branchThenSubject)).toBe(
      "/en/teachers?branch=miami",
    );
  });
});
