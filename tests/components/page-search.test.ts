import { createElement, type ComponentProps } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { SearchPanel } from "@/components/shell/PageSearch";
import { normalizeForSearch, searchPages, type PageEntry } from "@/components/shell/page-search";
import { I18nProvider } from "@/i18n/I18nProvider";
import ar from "@/i18n/dictionaries/ar.json";
import en from "@/i18n/dictionaries/en.json";

// The panel imports the search server action (database, session); a render test needs none of it.
vi.mock("server-only", () => ({}));
vi.mock("@/app/[lang]/(admin)/admin/search-actions", () => ({ searchStudentsAction: vi.fn() }));

describe("normalizeForSearch", () => {
  it("treats hamza forms of alif as plain alif", () => {
    expect(normalizeForSearch("الإعدادات")).toBe(normalizeForSearch("الاعدادات"));
    expect(normalizeForSearch("أإآ")).toBe("ااا");
  });

  it("strips diacritics and tatweel, maps taa marbuta and alif maqsura", () => {
    expect(normalizeForSearch("مُدرّسة")).toBe("مدرسه");
    expect(normalizeForSearch("مـــدرسة")).toBe("مدرسه");
    expect(normalizeForSearch("مستوى")).toBe("مستوي");
    expect(normalizeForSearch("ًٌٍَُِّْ")).toBe("");
  });

  it("lowercases and trims", () => {
    expect(normalizeForSearch("  STUDENTS ")).toBe("students");
  });
});

describe("searchPages", () => {
  const entries: PageEntry[] = [
    { key: "settings", label: "الإعدادات", href: "/admin/settings", soon: true },
    { key: "students", label: "الطلاب", href: "/admin/students", soon: true },
  ];

  it("matches Arabic as people type it", () => {
    expect(searchPages(entries, "اعدادات").map((e) => e.key)).toEqual(["settings"]);
  });

  it("returns every entry for an empty or blank query", () => {
    expect(searchPages(entries, "").length).toBe(2);
    expect(searchPages(entries, "   ").length).toBe(2);
  });

  it("is case-insensitive", () => {
    expect(
      searchPages(
        [{ key: "students", label: "Students", href: "/admin/students", soon: false }],
        "STU",
      ),
    ).toHaveLength(1);
  });

  it("keeps the input order and returns nothing when nothing matches", () => {
    const both = [
      { key: "students", label: "Students", href: "/admin/students", soon: false },
      { key: "staff", label: "Staff", href: "/admin/staff", soon: true },
    ] satisfies PageEntry[];
    expect(searchPages(both, "s").map((e) => e.key)).toEqual(["students", "staff"]);
    expect(searchPages(both, "zzz")).toEqual([]);
  });

  it("keeps extra fields on the entries it returns", () => {
    const withIcon = [{ ...entries[0], icon: "Settings" }];
    expect(searchPages(withIcon, "اعدادات")[0].icon).toBe("Settings");
  });
});

describe("PageSearch", () => {
  const entries = [{ key: "students", label: "Students", href: "/admin/students", soon: false, icon: "Users" }] as const;
  const DICTS = { ar, en } as const;

  const render = (locale: "ar" | "en", canSearchStudents: boolean) =>
    renderToStaticMarkup(
      createElement(
        I18nProvider,
        { locale, t: DICTS[locale].client } as ComponentProps<typeof I18nProvider>,
        createElement(SearchPanel, {
          entries,
          soonLabel: "Soon",
          canSearchStudents,
          onOpenPage: () => {},
          onOpenStudent: () => {},
        }),
      ),
    );

  for (const locale of ["ar", "en"] as const) {
    const search = DICTS[locale].client.search;

    it(`${locale}: hides the students section without canSearchStudents`, () => {
      const html = render(locale, false);
      expect(html).not.toContain(search.scanLabel);
      expect(html).not.toContain(search.placeholderStudents);
      expect(html).toContain(search.placeholder);
    });

    it(`${locale}: offers student search and the scan field with canSearchStudents`, () => {
      const html = render(locale, true);
      expect(html).toContain(search.scanLabel);
      expect(html).toContain(search.placeholderStudents);
    });
  }

  it("both dictionaries carry the same search keys", () => {
    expect(Object.keys(ar.client.search).sort()).toEqual(Object.keys(en.client.search).sort());
  });
});
