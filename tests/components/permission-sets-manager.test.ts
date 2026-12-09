import { createElement, type ComponentProps } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { PermissionSetsManager } from "@/components/permission-sets/PermissionSetsManager";
import { I18nProvider } from "@/i18n/I18nProvider";
import en from "@/i18n/dictionaries/en.json";
import { interpolate } from "@/i18n/interpolate";
import type { PermissionSetRow } from "@/server/permission-sets";

// The manager imports server actions (database, session); a render test needs none of them.
vi.mock("server-only", () => ({}));
vi.mock("@/app/[lang]/(admin)/admin/permission-sets/actions", () => ({
  createPermissionSetAction: vi.fn(),
  updatePermissionSetAction: vi.fn(),
  deletePermissionSetAction: vi.fn(),
}));

const s = en.client.permissionSets;

const row = (over: Partial<PermissionSetRow> = {}): PermissionSetRow => ({
  id: "s1",
  centerId: "c1",
  centerName: "ميامي",
  centerNameEn: "Miami",
  name: "استقبال",
  nameEn: "Reception",
  permissions: ["rooms.view"],
  holders: 0,
  editable: true,
  ...over,
});

const render = (sets: PermissionSetRow[]) =>
  renderToStaticMarkup(
    createElement(
      I18nProvider,
      { locale: "en", t: en.client } as ComponentProps<typeof I18nProvider>,
      createElement(PermissionSetsManager, { sets, branch: { name: "ميامي", nameEn: "Miami" }, canChooseAll: true }),
    ),
  );
const hasButton = (html: string, text: string) => html.includes(`>${text}<`);

describe("PermissionSetsManager", () => {
  it("an editable row offers edit and delete, not view", () => {
    const html = render([row()]);
    expect(hasButton(html, s.edit)).toBe(true);
    expect(hasButton(html, s.delete)).toBe(true);
    expect(hasButton(html, s.view)).toBe(false);
  });

  it("a row that isn't editable offers view only", () => {
    const html = render([row({ editable: false })]);
    expect(hasButton(html, s.view)).toBe(true);
    expect(hasButton(html, s.delete)).toBe(false);
    expect(hasButton(html, s.edit)).toBe(false);
  });

  it("shows the local name and the branch, or all branches", () => {
    const html = render([row(), row({ id: "s2", centerId: null, centerName: null, centerNameEn: null })]);
    expect(html).toContain("Reception");
    expect(html).toContain("Miami");
    expect(html).toContain(s.allBranches);
  });

  it("counts holders through holdersCount, phrased to suit any count", () => {
    expect(render([row({ holders: 3 })])).toContain(interpolate(s.holdersCount, { count: "3" }));
    expect(render([row({ holders: 1 })])).toContain("Accounts: 1");
  });

  it("an empty list says so", () => {
    expect(render([])).toContain(s.empty);
  });

  it("has the add button", () => {
    expect(render([])).toContain(s.add);
  });
});
