import { createElement, type ComponentProps } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { PausesPanel } from "@/components/groups/PausesPanel";
import { RoomsManager } from "@/components/rooms/RoomsManager";
import { NamedItemsManager } from "@/components/settings/NamedItemsManager";
import { TeachersManager } from "@/components/teachers/TeachersManager";
import { I18nProvider } from "@/i18n/I18nProvider";
import en from "@/i18n/dictionaries/en.json";
import type { AreaRights } from "@/lib/permissions";

// The managers import server actions (database, session); a render test needs none of them.
vi.mock("server-only", () => ({}));
vi.mock("@/app/[lang]/(admin)/admin/rooms/actions", () => ({
  createRoomAction: vi.fn(),
  updateRoomAction: vi.fn(),
  deleteRoomAction: vi.fn(),
}));
vi.mock("@/app/[lang]/(admin)/admin/settings/actions", () => ({
  createLevelAction: vi.fn(),
  updateLevelAction: vi.fn(),
  deleteLevelAction: vi.fn(),
  createSubjectAction: vi.fn(),
  updateSubjectAction: vi.fn(),
  deleteSubjectAction: vi.fn(),
}));
vi.mock("@/app/[lang]/(admin)/admin/teachers/actions", () => ({
  createTeacherAction: vi.fn(),
  updateTeacherAction: vi.fn(),
  deleteTeacherAction: vi.fn(),
  setTeacherActiveAction: vi.fn(),
}));
vi.mock("@/app/[lang]/(admin)/admin/groups/actions", () => ({
  addGroupPauseAction: vi.fn(),
  deleteGroupPauseAction: vi.fn(),
}));

const view: AreaRights = { view: true, add: false, edit: false, delete: false };
const editOnly: AreaRights = { ...view, edit: true };

const render = (child: ReturnType<typeof createElement>) =>
  renderToStaticMarkup(
    createElement(I18nProvider, { locale: "en", t: en.client } as ComponentProps<typeof I18nProvider>, child),
  );
const hasButton = (html: string, text: string) => html.includes(`>${text}<`);

const room = { id: "r1", centerId: "c1", centerName: "Main", centerNameEn: null, name: "Hall A", capacity: 20, groupCount: 0 };
const level = { id: "l1", centerId: "c1", centerName: "Main", centerNameEn: null, name: "Grade 1", nameEn: null, sortOrder: 1 };
const teacher = {
  id: "t1",
  centerId: "c1",
  centerName: "Main",
  centerNameEn: null,
  name: "Mona Ali",
  nameEn: null,
  phone: null,
  active: true,
  showOnWebsite: false,
  hasPhoto: true,
  bio: null,
  bioEn: null,
  subjects: [],
};

describe("RoomsManager shows only the controls the holder's cells allow", () => {
  const html = (rights: AreaRights) =>
    render(createElement(RoomsManager, { rooms: [room], canAdd: true, rights }));
  const s = en.client.rooms;

  it("view only: the name, no add, edit or delete", () => {
    const out = html(view);
    expect(out).toContain("Hall A");
    for (const t of [s.add, s.edit, s.delete]) expect(hasButton(out, t)).toBe(false);
  });
  it("edit only: edit but not delete or add", () => {
    const out = html(editOnly);
    expect(hasButton(out, s.edit)).toBe(true);
    expect(hasButton(out, s.delete)).toBe(false);
    expect(hasButton(out, s.add)).toBe(false);
  });
  it("add and delete show their own controls", () => {
    const out = html({ ...view, add: true, delete: true });
    expect(hasButton(out, s.add)).toBe(true);
    expect(hasButton(out, s.delete)).toBe(true);
    expect(hasButton(out, s.edit)).toBe(false);
  });
});

describe("NamedItemsManager (levels)", () => {
  const html = (rights: AreaRights) =>
    render(createElement(NamedItemsManager, { kind: "levels", items: [level], canAdd: true, rights }));
  const s = en.client.settings;

  it("view only: the name, no add, edit or delete", () => {
    const out = html(view);
    expect(out).toContain("Grade 1");
    for (const t of [s.add, s.edit, s.delete]) expect(hasButton(out, t)).toBe(false);
  });
  it("edit only: edit but not delete or add", () => {
    const out = html(editOnly);
    expect(hasButton(out, s.edit)).toBe(true);
    expect(hasButton(out, s.delete)).toBe(false);
    expect(hasButton(out, s.add)).toBe(false);
  });
});

describe("TeachersManager", () => {
  const html = (rights: AreaRights) =>
    render(
      createElement(TeachersManager, { teachers: [teacher], subjects: [], canAdd: true, addCenterId: "c1", rights }),
    );
  const s = en.client.teachers;

  it("view only: the name, no add, edit, active switch or delete", () => {
    const out = html(view);
    expect(out).toContain("Mona Ali");
    for (const t of [s.add, s.edit, s.delete, s.deactivate, s.activate]) expect(hasButton(out, t)).toBe(false);
  });
  it("edit only: edit and the active switch but not delete or add", () => {
    const out = html(editOnly);
    expect(hasButton(out, s.edit)).toBe(true);
    expect(hasButton(out, s.deactivate)).toBe(true);
    expect(hasButton(out, s.delete)).toBe(false);
    expect(hasButton(out, s.add)).toBe(false);
  });
  it("add only: the add button and nothing on the row", () => {
    const out = html({ ...view, add: true });
    expect(hasButton(out, s.add)).toBe(true);
    expect(hasButton(out, s.edit)).toBe(false);
  });
});

describe("PausesPanel", () => {
  const pauses = [{ id: "p1", fromMonth: "2026-01", toMonth: "2026-02", reason: null }];
  const html = (canEdit: boolean) =>
    render(createElement(PausesPanel, { groupId: "g1", pauses, canEdit }));

  it("canEdit false: no add-pause form and no delete", () => {
    const out = html(false);
    expect(out).not.toContain("<form");
    expect(hasButton(out, en.client.groups.pauseDelete)).toBe(false);
  });
  it("canEdit true: the add-pause form and delete", () => {
    const out = html(true);
    expect(out).toContain("<form");
    expect(hasButton(out, en.client.groups.pauseDelete)).toBe(true);
  });
});
