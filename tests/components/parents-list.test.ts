import { createElement, type ComponentProps } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { ParentEditor } from "@/components/parents/ParentEditor";
import { ParentPageHeader, ParentsPageHeader } from "@/components/parents/ParentHeaders";
import { ParentsList } from "@/components/parents/ParentsList";
import { I18nProvider } from "@/i18n/I18nProvider";
import ar from "@/i18n/dictionaries/ar.json";
import en from "@/i18n/dictionaries/en.json";
import { formatNumber } from "@/i18n/format";
import { interpolate } from "@/i18n/interpolate";
import type { ParentRow } from "@/server/students/parents";

// The editor imports a server action (database, session); a render test needs none of it.
vi.mock("server-only", () => ({}));
vi.mock("@/app/[lang]/(admin)/admin/parents/actions", () => ({
  updateParentAction: vi.fn(),
  createParentAction: vi.fn(),
  deleteParentAction: vi.fn(),
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }) }));

const DICTS = { ar, en } as const;

const inProvider = (locale: keyof typeof DICTS, child: ReturnType<typeof createElement>) =>
  renderToStaticMarkup(
    createElement(I18nProvider, { locale, t: DICTS[locale].client } as ComponentProps<typeof I18nProvider>, child),
  );

const row = (over: Partial<ParentRow> = {}): ParentRow => ({
  id: "p1",
  centerId: "c1",
  centerName: "ميامي",
  centerNameEn: "Miami",
  name: "أحمد علي",
  phone: "01012345678",
  phone2: null,
  studentCount: 2,
  ...over,
});

describe.each(["ar", "en"] as const)("parents (%s)", (locale) => {
  const t = DICTS[locale].client.parents;

  it("lists each family with its name and phones in <bdi>, its students count, and a link to its page", () => {
    const html = renderToStaticMarkup(
      createElement(ParentsList, {
        rows: [row(), row({ id: "p2", name: "منى حسن", phone2: "01198765432", studentCount: 0 })],
        locale,
        t,
        showBranch: true,
      }),
    );
    expect(html).toContain("<bdi>أحمد علي</bdi>");
    expect(html).toMatch(/<bdi[^>]*>01012345678<\/bdi>/);
    expect(html).toMatch(/<bdi[^>]*>01198765432<\/bdi>/);
    expect(html).toContain(`href="/${locale}/admin/parents/p1"`);
    expect(html).toContain(t.noStudents);
    expect(html).toContain(locale === "en" ? "Students: 2" : "الطلاب: 2");
    expect(html).toContain(`<bdi>${locale === "en" ? "Miami" : "ميامي"}</bdi>`);
  });

  it("the editor has the name and both phones, filled in", () => {
    const html = renderToStaticMarkup(
      createElement(
        I18nProvider,
        { locale, t: DICTS[locale].client } as ComponentProps<typeof I18nProvider>,
        createElement(ParentEditor, { parent: { id: "p1", name: "أحمد علي", phone: "01012345678", phone2: null } }),
      ),
    );
    expect(html).toMatch(/name="name"[^>]*value="أحمد علي"/);
    expect(html).toMatch(/name="phone"[^>]*value="01012345678"/);
    expect(html).toContain('name="phone2"');
    expect(html).toContain(`>${t.save}</button>`);
  });

  it("says the list stops at 200 only when more matched, with the number formatted for the language", () => {
    const rows = Array.from({ length: 200 }, (_, i) => row({ id: `p${i}` }));
    const line = interpolate(t.truncated, { count: formatNumber(200, locale) });
    const full = renderToStaticMarkup(createElement(ParentsList, { rows, locale, t, showBranch: false }));
    expect(full).not.toContain(line);
    const cut = renderToStaticMarkup(createElement(ParentsList, { rows, locale, t, showBranch: false, truncated: true }));
    expect(cut).toContain(line);
    expect(line).toContain(locale === "en" ? "Showing the first 200" : "بيظهر أول 200");
  });

  it("«ولي أمر جديد» shows only with parents.add; «امسح ولي الأمر» only with parents.delete", () => {
    const withAdd = inProvider(locale, createElement(ParentsPageHeader, { title: t.title, canAdd: true, canWrite: true }));
    expect(withAdd).toContain(t.add);
    const withoutAdd = inProvider(locale, createElement(ParentsPageHeader, { title: t.title, canAdd: false, canWrite: true }));
    expect(withoutAdd).toContain(t.title);
    expect(withoutAdd).not.toContain(t.add);

    const header = (canDelete: boolean) =>
      inProvider(locale, createElement(ParentPageHeader, { id: "p1", name: "أحمد علي", branch: null, canDelete }));
    expect(header(true)).toContain(t.delete);
    expect(header(true)).toContain("<bdi>أحمد علي</bdi>");
    expect(header(false)).not.toContain(t.delete);
  });
});
