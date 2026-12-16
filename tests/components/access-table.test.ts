import { createElement, type ComponentProps } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { AccessTable } from "@/components/permission-sets/AccessTable";
import { I18nProvider } from "@/i18n/I18nProvider";
import ar from "@/i18n/dictionaries/ar.json";
import en from "@/i18n/dictionaries/en.json";
import type { Permission } from "@/lib/permissions";

const DICTS = { ar, en } as const;

const render = (locale: "ar" | "en", props: ComponentProps<typeof AccessTable>) =>
  renderToStaticMarkup(
    createElement(
      I18nProvider,
      { locale, t: DICTS[locale].client } as ComponentProps<typeof I18nProvider>,
      createElement(AccessTable, props),
    ),
  );

const count = (html: string, re: RegExp) => html.match(re)?.length ?? 0;
const CHECKBOX = /<input[^>]*type="checkbox"/g;

/** The markup of the fieldset whose legend starts with `label`. */
function fieldsetOf(html: string, label: string): string {
  const parts = html.split("<fieldset").slice(1);
  const found = parts.find((p) => {
    const legend = p.match(/<legend[^>]*>([\s\S]*?)<\/legend>/)?.[1] ?? "";
    return legend.replace(/<[^>]+>/g, "").startsWith(label);
  });
  if (!found) throw new Error(`no fieldset for ${label}`);
  return found.slice(0, found.indexOf("</fieldset>"));
}

/** Visible text: tags stripped, attributes dropped with them. */
const textOf = (html: string) => html.replace(/<[^>]+>/g, " ");

describe.each(["ar", "en"] as const)("AccessTable (%s)", (locale) => {
  const t = DICTS[locale].client;
  const cells = t.permissions.cells as Record<string, string>;

  it("has 14 fieldsets and exactly 46 checkboxes", () => {
    const html = render(locale, { value: [] });
    expect(count(html, /<fieldset/g)).toBe(14);
    expect(count(html, CHECKBOX)).toBe(46);
  });

  it("the attendance row has 3 checkboxes and one dash", () => {
    const row = fieldsetOf(render(locale, { value: [] }), t.permissions.areas.attendance);
    expect(count(row, CHECKBOX)).toBe(3);
    expect(count(row, /—/g)).toBe(1);
  });

  it("every aria-label is a cell label, and every checkbox is named permissions", () => {
    const html = render(locale, { value: [] });
    const labels = [...html.matchAll(/aria-label="([^"]*)"/g)].map((m) => m[1]);
    expect(labels).toHaveLength(46);
    const known = new Set(Object.values(cells).map((v) => v.replace(/&/g, "&amp;")));
    for (const l of labels) expect(known.has(l), l).toBe(true);
    expect(count(html, /name="permissions"/g)).toBe(46);
  });

  it("uses the given input name", () => {
    expect(count(render(locale, { value: [], name: "grants" }), /name="grants"/g)).toBe(46);
  });

  it("shows no key-like text", () => {
    for (const readOnly of [false, true]) {
      const html = render(locale, { value: ["rooms.view", "staff.add"], readOnly });
      expect(textOf(html)).not.toMatch(/\b[a-z]+[A-Za-z]*\.(view|add|edit|delete)\b/);
    }
  });

  it("marks unbuilt rows soon: exams yes, payments, attendance, students and teachers no", () => {
    const html = render(locale, { value: [] });
    expect(fieldsetOf(html, t.permissions.areas.exams)).toContain(t.permissionSets.soon);
    expect(fieldsetOf(html, t.permissions.areas.payments)).not.toContain(t.permissionSets.soon);
    expect(fieldsetOf(html, t.permissions.areas.attendance)).not.toContain(t.permissionSets.soon);
    expect(fieldsetOf(html, t.permissions.areas.students)).not.toContain(t.permissionSets.soon);
    expect(fieldsetOf(html, t.permissions.areas.teachers)).not.toContain(t.permissionSets.soon);
  });

  it("read-only renders no inputs, with the granted cells named for screen readers", () => {
    const html = render(locale, { value: ["rooms.view"], readOnly: true });
    expect(count(html, /<input/g)).toBe(0);
    expect(fieldsetOf(html, t.permissions.areas.rooms)).toContain(cells["rooms.view"]);
  });

  it("ticks exactly the given cells", () => {
    const html = render(locale, { value: ["rooms.view"] satisfies Permission[] });
    const checked = [...html.matchAll(/<input[^>]*>/g)].filter((m) => /\schecked=""/.test(m[0]));
    expect(checked).toHaveLength(1);
    expect(checked[0][0]).toContain('value="rooms.view"');
  });
});
