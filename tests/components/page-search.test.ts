import { describe, expect, it } from "vitest";
import { normalizeForSearch, searchPages, type PageEntry } from "@/components/shell/page-search";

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
