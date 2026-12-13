import { createElement, Fragment, type ComponentProps, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { AccountEditor, type EditableAccount } from "@/components/staff/AccountEditor";
import { NewAccountDialog } from "@/components/staff/NewAccountDialog";
import { StaffList } from "@/components/staff/StaffList";
import { I18nProvider } from "@/i18n/I18nProvider";
import ar from "@/i18n/dictionaries/ar.json";
import en from "@/i18n/dictionaries/en.json";
import type { AccountRow } from "@/server/accounts";

// The components import server actions (database, session); a render test needs none of them.
vi.mock("server-only", () => ({}));
vi.mock("@/app/[lang]/(admin)/admin/staff/actions", () => ({
  createAccountAction: vi.fn(),
  updateAccountAction: vi.fn(),
  resetAccountPasswordAction: vi.fn(),
  setAccountActiveAction: vi.fn(),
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
const unescape = (s: string) => s.replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&#x27;/g, "'");
const textOf = (html: string) => unescape(html.replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ");

const wrap = (locale: "ar" | "en", el: ReturnType<typeof createElement>) =>
  renderToStaticMarkup(
    createElement(I18nProvider, { locale, t: DICTS[locale].client } as ComponentProps<typeof I18nProvider>, el),
  );

/** The `<input …>` tag with this name, or null. */
const inputTag = (html: string, name: string) => html.match(new RegExp(`<input[^>]*name="${name}"[^>]*>`))?.[0] ?? null;

const account = (over: Partial<EditableAccount> = {}): EditableAccount => ({
  id: "u1",
  name: "إسراء",
  username: "esraa",
  email: "esraa@saqr.com",
  phone: null,
  role: "manager",
  active: true,
  permissionSet: null,
  permissions: [],
  ...over,
});

const row = (over: Partial<AccountRow> = {}): AccountRow => ({
  id: "u1",
  name: "إسراء",
  username: "esraa",
  email: "esraa@saqr.com",
  role: "staff",
  centerId: "c1",
  centerName: "ميامي",
  centerNameEn: "Miami",
  phone: null,
  active: true,
  manageable: true,
  permissionSet: null,
  ...over,
});

describe.each(["ar", "en"] as const)("staff accounts by email (%s)", (locale) => {
  const s = DICTS[locale].client.staff;

  it("the new-account popup asks for an email, never a username", () => {
    const html = wrap(locale, createElement(NewAccountDialog, { roles: ["staff"], sets: [], defaultOpen: true }));
    expect(inputTag(html, "username")).toBeNull();
    expect(textOf(html)).not.toContain(s.username);
    const email = inputTag(html, "email");
    expect(email).not.toBeNull();
    expect(email).toMatch(/\stype="email"/);
    expect(email).toMatch(/\srequired=""/);
    expect(email).toMatch(/\smaxLength="254"/);
    expect(email).toMatch(/\sdir="ltr"/);
    expect(email).toContain('placeholder="esraa@saqr.com"');
    expect(textOf(html)).toContain(s.email);
    expect(textOf(html)).toContain(s.emailHint);
    // The other fields stay.
    for (const name of ["name", "password", "phone"]) expect(inputTag(html, name), name).not.toBeNull();
    expect(html).toContain('name="role"');
  });

  it("the editor edits the email in place of showing the username", () => {
    const html = wrap(locale, createElement(AccountEditor, { account: account(), roleOptions: [], sets: [] }));
    const email = inputTag(html, "email");
    expect(email).toContain('value="esraa@saqr.com"');
    expect(email).toMatch(/\stype="email"/);
    expect(email).toMatch(/\srequired=""/);
    expect(inputTag(html, "username")).toBeNull();
    expect(textOf(html)).not.toContain(s.username);
  });

  it("a username-made account shows its username and offers to add an email", () => {
    const html = wrap(
      locale,
      createElement(AccountEditor, { account: account({ email: null, username: "staff.miami" }), roleOptions: [], sets: [] }),
    );
    const email = inputTag(html, "email");
    expect(email).toContain('value=""');
    expect(email).not.toMatch(/\srequired=""/);
    expect(html).toMatch(/<bdi[^>]*>staff\.miami<\/bdi>/);
    expect(textOf(html)).toContain(s.emailUnsetHint.split("{username}")[0].trim());
  });

  it("the list shows the email; a username-made account shows its username with no email", () => {
    const html = renderToStaticMarkup(
      createElement(StaffList, {
        accounts: [row(), row({ id: "u2", name: "قديم", username: "staff.miami", email: null })],
        locale,
        s,
        roles: DICTS[locale].client.roles,
      }),
    );
    const [first, second] = html.split("</li>");
    expect(first).toMatch(/<bdi[^>]*>esraa@saqr\.com<\/bdi>/);
    expect(textOf(first)).toContain(s.email);
    expect(textOf(first)).not.toContain(s.username);
    expect(first).not.toContain(">esraa<");
    expect(second).toMatch(/<bdi[^>]*>staff\.miami<\/bdi>/);
    expect(textOf(second)).toContain(s.username);
    expect(textOf(second)).toContain(s.noEmail);
  });

  it("search says it matches the email", () => {
    expect(s.searchPlaceholder.toLowerCase()).toContain(s.email.toLowerCase());
  });
});
