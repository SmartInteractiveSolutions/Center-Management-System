import { createElement, type ComponentProps } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { ParentEditor } from "@/components/parents/ParentEditor";
import { ParentsList } from "@/components/parents/ParentsList";
import { I18nProvider } from "@/i18n/I18nProvider";
import ar from "@/i18n/dictionaries/ar.json";
import en from "@/i18n/dictionaries/en.json";
import type { ParentRow } from "@/server/students/parents";

// The editor imports a server action (database, session); a render test needs none of it.
vi.mock("server-only", () => ({}));
vi.mock("@/app/[lang]/(admin)/admin/parents/actions", () => ({ updateParentAction: vi.fn() }));

const DICTS = { ar, en } as const;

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
});
