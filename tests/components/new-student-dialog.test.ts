import { createElement, Fragment, type ComponentProps, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { LookupMessage, NewStudentDialog } from "@/components/students/NewStudentDialog";
import { ParentPhoneLookup, shouldLookUpParent } from "@/components/students/ParentPhoneLookup";
import { I18nProvider } from "@/i18n/I18nProvider";
import ar from "@/i18n/dictionaries/ar.json";
import en from "@/i18n/dictionaries/en.json";
import { interpolate } from "@/i18n/interpolate";
import type { CardLookup } from "@/server/students/cards";

// The popup imports server actions (database, session); a render test needs none of them.
vi.mock("server-only", () => ({}));
vi.mock("@zxing/browser", () => ({ BrowserMultiFormatReader: vi.fn(), BrowserCodeReader: {} }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }) }));
vi.mock("@/app/[lang]/(admin)/admin/cards/actions", () => ({
  createCardBatchAction: vi.fn(),
  getBatchPrintDataAction: vi.fn(),
  lookupCardAction: vi.fn(),
}));
vi.mock("@/app/[lang]/(admin)/admin/students/actions", () => ({
  registerStudentAction: vi.fn(),
  findParentByPhoneAction: vi.fn(),
  restoreStudentAction: vi.fn(),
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
const unescape = (s: string) => s.replace(/&#x27;/g, "'").replace(/&amp;/g, "&");
type L = keyof typeof DICTS;

/** The markup with the quote entities read back, so dictionary text compares as written. */
const render = (el: ReactElement, locale: L = "en") =>
  unescape(
    renderToStaticMarkup(
      createElement(I18nProvider, { locale, t: DICTS[locale].client } as ComponentProps<typeof I18nProvider>, el),
    ),
  );

const LEVELS = [{ id: "l1", name: "الصف الأول الثانوي", nameEn: "Grade 10" }];
const GROUPS = [
  {
    id: "g1",
    levelId: "l1",
    active: true,
    group: {
      level: { name: "الصف الأول الثانوي", nameEn: "Grade 10" },
      subject: { name: "رياضيات", nameEn: "Maths" },
      teacher: { name: "أحمد سمير", nameEn: null },
      startTime: "16:00",
      weekdays: [6, 2],
    },
  },
];

const dialog = (props: Partial<ComponentProps<typeof NewStudentDialog>> = {}, locale: L = "en") =>
  render(
    createElement(NewStudentDialog, {
      levels: LEVELS,
      groups: GROUPS,
      canWrite: true,
      open: true,
      onOpenChange: () => {},
      ...props,
    }),
    locale,
  );

/** Visible text: scripts (React's form-action helper) dropped, tags stripped with their attributes. */
const textOf = (html: string) => html.replace(/<script\b[\s\S]*?<\/script>/g, " ").replace(/<[^>]+>/g, " ");
/** Anything that reads like code on screen: a `{token}`, a dictionary path, a permission key, a lookup kind. */
const CODE_LIKE = /\{\w+\}|\b[a-z]+\.[a-z]+[A-Za-z]*\b|\b(otherBranch|lookup[A-Z]\w*|cardInUse|parentPhoneTaken)\b/;

const LOOKUPS: CardLookup[] = [
  { kind: "blank", code: "M-000123" },
  { kind: "active", code: "M-000124", studentId: "s1", studentName: "يوسف أحمد", studentCode: "M-000124", deleted: false },
  { kind: "active", code: "M-000125", studentId: "s2", studentName: "سلمى علي", studentCode: "M-000125", deleted: true },
  { kind: "retired", code: "M-000126", reason: "lost", studentId: "s3", studentName: "عمر خالد", currentCode: "M-000140" },
  { kind: "retired", code: "M-000127", reason: "term", studentId: null, studentName: null, currentCode: null },
  { kind: "otherBranch" },
  { kind: "unknown" },
  { kind: "invalid" },
];

describe.each(["ar", "en"] as const)("NewStudentDialog (%s)", (locale) => {
  const t = DICTS[locale].client;
  const s = t.students;

  it("NewStudentDialog keeps the form locked until a blank lookup", () => {
    const locked = dialog({}, locale);
    // Step 1: the card field, focused, with the camera.
    expect(locked).toContain(`>${s.cardLabel}</label>`);
    expect(locked).toMatch(/<input[^>]*autofocus/i);
    expect(locked).toContain(`aria-label="${t.scan.camera}"`);
    // Step 2 is there but locked, and nothing carries a code yet.
    expect(locked).toMatch(/<fieldset[^>]*disabled=""/);
    expect(locked).toContain(s.formLocked);
    expect(locked).not.toContain('name="code"');
    expect(locked).toMatch(/<button[^>]*type="submit"[^>]*disabled=""/);

    const open = dialog({ checked: { kind: "blank", code: "M-000123" } }, locale);
    expect(open).not.toMatch(/<fieldset[^>]*\sdisabled=""/);
    expect(open).toContain('name="code" value="M-000123"');
    expect(open).toContain("<bdi>M-000123</bdi>");
    expect(open).toContain(s.lookupBlank);
    expect(open).toContain(`>${s.changeCard}</button>`);
    // The ID is locked in: no scan field any more.
    expect(open).not.toContain(`aria-label="${t.scan.camera}"`);
    // The fields of step 2.
    for (const name of ["fullName", "levelId", "parentPhone", "gender", "phone", "school", "address", "notes"]) {
      expect(open, name).toContain(`name="${name}"`);
    }
    expect(open).toContain(`>${s.register}</button>`);
    expect(open).toContain(`<summary`);
    expect(open).toContain(s.extras);
    expect(open).toContain(locale === "en" ? "Grade 10" : "الصف الأول الثانوي");
  });

  it("NewStudentDialog shows each lookup message; never renders a code-style key", () => {
    const html = (l: CardLookup) => render(createElement(LookupMessage, { lookup: l }), locale);
    expect(html(LOOKUPS[0])).toContain(s.lookupBlank);

    const active = html(LOOKUPS[1]);
    expect(active).toContain(interpolate(s.lookupActive, { name: "<bdi>يوسف أحمد</bdi>" }));
    expect(active).toContain(`href="/${locale}/admin/students/s1"`);
    expect(html(LOOKUPS[2])).toContain(s.deletedStudent);

    const lost = html(LOOKUPS[3]);
    expect(lost).toContain(s.lookupRetired);
    expect(lost).toContain(interpolate(s.retiredOwner, { name: "<bdi>عمر خالد</bdi>" }));
    expect(lost).toContain(interpolate(s.retiredNow, { code: "<bdi>M-000140</bdi>" }));
    expect(lost).toContain(s.retiredLost);
    expect(lost).toContain(`href="/${locale}/admin/students/s3"`);
    const term = html(LOOKUPS[4]);
    expect(term).toContain(s.lookupRetired);
    expect(term).toContain(s.retiredTerm);

    expect(html(LOOKUPS[5])).toContain(s.lookupOtherBranch);
    expect(html(LOOKUPS[6])).toContain(s.lookupUnknown);
    expect(html(LOOKUPS[7])).toContain(s.lookupInvalid);

    for (const l of LOOKUPS) {
      const out = html(l);
      expect(out).toContain('role="status"');
      expect(textOf(out), l.kind).not.toMatch(CODE_LIKE);
    }
    expect(textOf(dialog({}, locale))).not.toMatch(CODE_LIKE);
    expect(textOf(dialog({ checked: { kind: "blank", code: "M-000123" } }, locale))).not.toMatch(CODE_LIKE);
  });

  it("NewStudentDialog in all-branches scope shows chooseBranch and no scan field", () => {
    const html = dialog({ canWrite: false }, locale);
    expect(html).toContain(t.errors.chooseBranch);
    expect(html).not.toContain(`aria-label="${t.scan.camera}"`);
    expect(html).not.toContain("<input");
    expect(html).not.toContain(`>${s.register}</button>`);
    // Even a blank card handed in is not offered for registration.
    expect(dialog({ canWrite: false, checked: { kind: "blank", code: "M-000123" } }, locale)).not.toContain('name="code"');
  });

  it("ParentPhoneLookup shows the found parent with children and «اربط»", () => {
    const parent = {
      id: "p1",
      name: "أحمد علي",
      children: [
        { id: "s1", fullName: "مريم" },
        { id: "s2", fullName: "عمر" },
      ],
    };
    const base = {
      id: "pp",
      phone: "01012345678",
      onPhoneChange: () => {},
      onLink: () => {},
      parentName: "",
      onParentNameChange: () => {},
      result: null,
    };
    const found = render(
      createElement(ParentPhoneLookup, { ...base, lookup: { kind: "found", parent }, linkedId: null }),
      locale,
    );
    // «أحمد علي — عنده ابنين هنا (مريم، عمر)», as the wireframe has it.
    expect(found).toContain(
      interpolate(s.foundParentTwo, {
        name: "<bdi>أحمد علي</bdi>",
        names: `<bdi>مريم</bdi>${s.listSeparator}<bdi>عمر</bdi>`,
      }),
    );
    expect(found).toMatch(new RegExp(`>${s.link}</button>`));
    // Not linked yet: no family is chosen, and no new-parent name either.
    expect(found).not.toContain('name="parentName"');
    expect(found).not.toContain('name="parentId"');

    const linked = render(
      createElement(ParentPhoneLookup, { ...base, lookup: { kind: "found", parent }, linkedId: "p1" }),
      locale,
    );
    expect(linked).toContain('name="parentMode" value="link"');
    expect(linked).toContain('name="parentId" value="p1"');
    expect(linked).toContain(`>${s.unlink}</button>`);

    const one = { ...parent, children: [parent.children[0]] };
    expect(
      render(createElement(ParentPhoneLookup, { ...base, lookup: { kind: "found", parent: one }, linkedId: null }), locale),
    ).toContain(interpolate(s.foundParentOne, { name: "<bdi>أحمد علي</bdi>", names: "<bdi>مريم</bdi>" }));
    const three = { ...parent, children: [...parent.children, { id: "s3", fullName: "ليلى" }] };
    expect(
      render(createElement(ParentPhoneLookup, { ...base, lookup: { kind: "found", parent: three }, linkedId: null }), locale),
    ).toContain(
      interpolate(s.foundParentMany, {
        name: "<bdi>أحمد علي</bdi>",
        count: "3",
        names: ["مريم", "عمر", "ليلى"].map((n) => `<bdi>${n}</bdi>`).join(s.listSeparator),
      }),
    );
    const childless = { ...parent, children: [] };
    expect(
      render(createElement(ParentPhoneLookup, { ...base, lookup: { kind: "found", parent: childless }, linkedId: null }), locale),
    ).toContain(interpolate(s.foundParentNone, { name: "<bdi>أحمد علي</bdi>" }));

    const none = render(createElement(ParentPhoneLookup, { ...base, lookup: { kind: "none" }, linkedId: null }), locale);
    expect(none).toContain('name="parentMode" value="new"');
    expect(none).toContain('name="parentName"');
    expect(none).toContain(s.newParentNote);

    // A phone another family holds, refused on save: offer «اربط» to that family.
    const taken = render(
      createElement(ParentPhoneLookup, {
        ...base,
        lookup: { kind: "none" },
        linkedId: null,
        result: {
          ok: false,
          error: { code: "parentPhoneTaken", params: { parentId: "p9" } },
          fieldErrors: { parentPhone: { code: "parentPhoneTaken", params: { parentId: "p9" } } },
        },
      }),
      locale,
    );
    expect(taken).toContain(t.errors.parentPhoneTaken);
    expect(taken).toMatch(new RegExp(`>${s.linkTaken}</button>`));
  });
});

describe("shouldLookUpParent", () => {
  it("looks up from 8 digits, in any accepted form", () => {
    expect(shouldLookUpParent("0101234")).toBe(false);
    expect(shouldLookUpParent("01012345")).toBe(true);
    expect(shouldLookUpParent("٠١٠١٢٣٤٥")).toBe(true);
    expect(shouldLookUpParent("+20 10 1234 5678")).toBe(true);
    expect(shouldLookUpParent("010-1")).toBe(false);
  });
});
