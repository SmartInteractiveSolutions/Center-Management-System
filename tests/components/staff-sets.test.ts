import { existsSync } from "node:fs";
import { createElement, Fragment, type ComponentProps, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { NewAccountDialog } from "@/components/staff/NewAccountDialog";
import { PermissionSetPicker } from "@/components/staff/PermissionSetPicker";
import { I18nProvider } from "@/i18n/I18nProvider";
import ar from "@/i18n/dictionaries/ar.json";
import en from "@/i18n/dictionaries/en.json";
import type { AssignableSet } from "@/server/permission-sets";

// The components import server actions (database, session); a render test needs none of them.
vi.mock("server-only", () => ({}));
vi.mock("@/app/[lang]/(admin)/admin/staff/actions", () => ({
  createAccountAction: vi.fn(),
  setAccountPermissionSetAction: vi.fn(),
}));
// Radix portals render nothing on the server; an open dialog here renders its content in place.
vi.mock("@/components/ui/dialog", () => {
  const pass = ({ children }: { children?: ReactNode }) => createElement(Fragment, null, children);
  const tag = (t: string) => {
    const Tag = ({ children }: { children?: ReactNode }) => createElement(t, null, children);
    return Tag;
  };
  return {
    Dialog: ({ open, children }: { open?: boolean; children?: ReactNode }) =>
      open ? createElement(Fragment, null, children) : null,
    DialogContent: tag("div"),
    DialogHeader: tag("div"),
    DialogFooter: tag("div"),
    DialogTitle: tag("h2"),
    DialogDescription: tag("p"),
    DialogClose: pass,
  };
});

const DICTS = { ar, en } as const;

const SETS: AssignableSet[] = [
  { id: "s1", name: "استقبال", nameEn: "Reception", centerId: "c1", permissions: ["rooms.view", "groups.view"] },
  { id: "s2", name: "محاسبة", nameEn: "Accounting", centerId: null, permissions: ["payments.view"] },
];

const wrap = (locale: "ar" | "en", el: ReturnType<typeof createElement>) =>
  renderToStaticMarkup(
    createElement(I18nProvider, { locale, t: DICTS[locale].client } as ComponentProps<typeof I18nProvider>, el),
  );

const dialog = (locale: "ar" | "en", props: Partial<ComponentProps<typeof NewAccountDialog>> = {}) =>
  wrap(locale, createElement(NewAccountDialog, { roles: ["staff"], sets: SETS, defaultOpen: true, ...props }));

const picker = (locale: "ar" | "en", props: Partial<ComponentProps<typeof PermissionSetPicker>> = {}) =>
  wrap(
    locale,
    createElement(PermissionSetPicker, {
      accountId: "u1",
      current: null,
      sets: SETS,
      currentPermissions: [],
      ...props,
    }),
  );

/** Visible text: tags stripped, attributes dropped with them. */
const textOf = (html: string) => html.replace(/<[^>]+>/g, " ");
const KEY_LIKE = /\b[a-z]+[A-Za-z]*\.(view|add|edit|delete)\b/;
const CHECKS = /lucide-check\b/g;
/** The values of the selected options. */
const selected = (html: string) =>
  [...html.matchAll(/<option[^>]*>/g)]
    .filter((m) => /\sselected=""/.test(m[0]))
    .map((m) => m[0].match(/value="([^"]*)"/)?.[1]);
const unescape = (s: string) => s.replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&#x27;/g, "'");

describe.each(["ar", "en"] as const)("staff and permission sets (%s)", (locale) => {
  const t = DICTS[locale].client;
  const name = (s: AssignableSet) => (locale === "en" && s.nameEn ? s.nameEn : s.name);

  it("the new-account popup has a required set select listing the given sets", () => {
    const html = dialog(locale);
    const select = html.match(/<select[^>]*name="permissionSetId"[^>]*>([\s\S]*?)<\/select>/);
    expect(select, "set select").not.toBeNull();
    expect(select![0]).toMatch(/<select[^>]*\srequired=""/);
    const options = [...select![1].matchAll(/<option[^>]*value="([^"]*)"[^>]*>([\s\S]*?)<\/option>/g)];
    // An empty placeholder first, so a set is always picked on purpose.
    expect(options[0][1]).toBe("");
    expect(selected(select![1]).filter(Boolean)).toEqual([]);
    const shown = options.filter((o) => o[1] !== "").map((o) => unescape(o[2]));
    expect(shown).toEqual([name(SETS[0]), `${name(SETS[1])} (${t.permissionSets.allBranches})`]);
  });

  it("a manager role hides the set select", () => {
    const html = dialog(locale, { roles: ["manager", "staff"] });
    expect(html).not.toContain('name="permissionSetId"');
  });

  it("with no sets to give, says so", () => {
    const html = dialog(locale, { sets: [] });
    expect(unescape(html)).toContain(t.staff.noSetsAvailable);
    expect(html).not.toContain('name="permissionSetId"');
  });

  it("with no roles to create here, asks for a branch", () => {
    const html = dialog(locale, { roles: [] });
    expect(unescape(html)).toContain(t.staff.chooseBranch);
    expect(html).not.toContain("<form");
  });

  it("closed, only the trigger shows", () => {
    const html = dialog(locale, { defaultOpen: false });
    expect(unescape(html)).toContain(t.staff.add);
    expect(html).not.toContain("<form");
  });

  it("an account with no set is asked for one, with nothing preselected", () => {
    const html = picker(locale);
    expect(unescape(html)).toContain(t.staff.needsSet);
    expect(html).toMatch(/<select[^>]*name="permissionSetId"[^>]*\srequired=""/);
    expect(selected(html).filter(Boolean)).toEqual([]);
    expect(html.match(CHECKS)).toBeNull();
  });

  it("an account with a set previews its cells read-only", () => {
    const html = picker(locale, {
      current: { id: "s1", name: SETS[0].name, nameEn: SETS[0].nameEn },
      currentPermissions: SETS[0].permissions,
    });
    expect(unescape(html)).not.toContain(t.staff.needsSet);
    expect(unescape(html)).toContain(t.staff.setGrants);
    expect(html.match(CHECKS)).toHaveLength(SETS[0].permissions.length);
    expect(html).not.toMatch(/type="checkbox"/);
    expect(selected(html)).toEqual(["s1"]);
  });

  it("a current set the actor can't give still shows, with its own cells", () => {
    const html = picker(locale, {
      current: { id: "s9", name: "قديمة", nameEn: "Old" },
      currentPermissions: ["rooms.view"],
    });
    expect(selected(html)).toEqual(["s9"]);
    expect(html.match(CHECKS)).toHaveLength(1);
  });

  it("offers «owner» when given, defaulting to a branch role that shows the branch", () => {
    const html = dialog(locale, { roles: ["owner", "manager", "staff"], branchName: "ميامي" });
    const role = html.match(/<select[^>]*name="role"[^>]*>([\s\S]*?)<\/select>/)![1];
    expect(role).toContain('value="owner"');
    expect(unescape(role)).toContain(t.roles.owner);
    // Never preselected, so an owner is only ever made on purpose.
    expect(selected(role)).toEqual(["manager"]);
    expect(html).toMatch(/<bdi>ميامي<\/bdi>/);
    expect(unescape(textOf(html))).toContain(t.staff.branch);
  });

  it("choosing «owner» hides the branch and the set fields", () => {
    const html = dialog(locale, { roles: ["owner", "manager", "staff"], branchName: "ميامي", defaultRole: "owner" });
    const role = html.match(/<select[^>]*name="role"[^>]*>([\s\S]*?)<\/select>/)![1];
    expect(selected(role)).toEqual(["owner"]);
    expect(html).not.toContain("ميامي");
    expect(html).not.toContain('name="permissionSetId"');
    expect(unescape(html)).not.toContain(t.staff.noSetsAvailable);
    expect(html.match(/<button[^>]*type="submit"[^>]*>/)![0]).not.toMatch(/\sdisabled=""/);
  });

  it("with no branch chosen, only «owner» is offered, with a hint for the other roles", () => {
    const html = dialog(locale, { roles: ["owner"], branchName: null });
    expect(html).toContain("<form");
    const role = html.match(/<select[^>]*name="role"[^>]*>([\s\S]*?)<\/select>/)![1];
    expect([...role.matchAll(/value="([^"]*)"/g)].map((m) => m[1])).toEqual(["owner"]);
    expect(html).not.toContain('name="permissionSetId"');
    expect(unescape(html)).toContain(t.staff.ownerOnlyHere);
  });

  it("a staff-only actor is never offered «owner»", () => {
    expect(dialog(locale, { roles: ["staff"] })).not.toContain('value="owner"');
  });

  it("shows no key-like text", () => {
    for (const html of [
      dialog(locale),
      dialog(locale, { sets: [] }),
      picker(locale),
      picker(locale, { current: { id: "s1", name: "x", nameEn: null }, currentPermissions: SETS[0].permissions }),
    ]) {
      expect(textOf(html)).not.toMatch(KEY_LIKE);
    }
  });
});

describe("one way in", () => {
  it("the separate new-account page is gone", () => {
    // Built from parts so a search for the old route finds nothing left behind.
    expect(existsSync(["src/app/[lang]/(admin)/admin/staff", "new", "page.tsx"].join("/"))).toBe(false);
    expect(existsSync("src/app/[lang]/(admin)/admin/staff/[id]/page.tsx")).toBe(true);
  });
});
