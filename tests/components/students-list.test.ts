import { createElement, Fragment, type ComponentProps, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { lookupCardAction } from "@/app/[lang]/(admin)/admin/cards/actions";
import { StudentsList, resolveSearchScan } from "@/components/students/StudentsList";
import { I18nProvider } from "@/i18n/I18nProvider";
import ar from "@/i18n/dictionaries/ar.json";
import en from "@/i18n/dictionaries/en.json";
import { formatNumber } from "@/i18n/format";
import { interpolate } from "@/i18n/interpolate";
import { groupDisplayName } from "@/lib/group-name";
import type { StudentRow } from "@/server/students/student-reads";

// The list imports server actions (database, session); a render test needs none of them.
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
const lookup = vi.mocked(lookupCardAction);
const unescape = (s: string) => s.replace(/&#x27;/g, "'").replace(/&amp;/g, "&");

const GROUP = {
  level: { name: "الصف الأول الثانوي", nameEn: "Grade 10" },
  subject: { name: "رياضيات", nameEn: "Maths" },
  teacher: { name: "أحمد سمير", nameEn: null },
  startTime: "16:00",
  weekdays: [6, 2],
};

const row = (over: Partial<StudentRow> = {}): StudentRow => ({
  id: "s1",
  code: "M-000123",
  fullName: "يوسف أحمد علي",
  levelName: "الصف الأول الثانوي",
  levelNameEn: "Grade 10",
  status: "active",
  deleted: false,
  parentPhone: "01012345678",
  groups: [GROUP],
  centerName: "ميامي",
  centerNameEn: "Miami",
  ...over,
});

const list = (props: Partial<ComponentProps<typeof StudentsList>> = {}, locale: keyof typeof DICTS = "en") =>
  unescape(
    renderToStaticMarkup(
      createElement(
        I18nProvider,
        { locale, t: DICTS[locale].client } as ComponentProps<typeof I18nProvider>,
        createElement(StudentsList, {
          rows: [row()],
          filters: { q: "", levelId: "", groupId: "", status: "" },
          levels: [{ id: "l1", name: "الصف الأول الثانوي", nameEn: "Grade 10" }],
          groups: [{ id: "g1", levelId: "l1", active: true, group: GROUP }],
          canAdd: true,
          canRestore: true,
          branchChosen: true,
          showBranch: false,
          ...props,
        }),
      ),
    ),
  );

beforeEach(() => lookup.mockReset());

describe("StudentsList search", () => {
  it("StudentsList search: a blank-card scan opens the popup with the code; a deleted student's card shows «طالب محذوف»", async () => {
    const s = en.client.students;
    lookup.mockResolvedValue({ ok: true, data: { kind: "blank", code: "M-000123" } });
    // What a scanner on an Arabic layout types; the server reads it.
    const blank = await resolveSearchScan("ة-000123", true);
    expect(lookup).toHaveBeenCalledExactlyOnceWith("ة-000123");
    expect(blank).toEqual({ kind: "register", lookup: { kind: "blank", code: "M-000123" } });
    const popup = list({ initialScan: blank });
    expect(popup).toContain(`<h2>${s.addTitle}</h2>`);
    expect(popup).toContain('name="code" value="M-000123"');
    expect(popup).toContain(s.lookupBlank);

    lookup.mockResolvedValue({
      ok: true,
      data: { kind: "active", code: "M-000124", studentId: "s9", studentName: "سلمى علي", studentCode: "M-000124", deleted: true },
    });
    const deleted = await resolveSearchScan("M-000124", true);
    expect(deleted).toEqual({ kind: "deleted", studentId: "s9", name: "سلمى علي", code: "M-000124" });
    const notice = list({ initialScan: deleted });
    expect(notice).toContain(s.deletedStudent);
    expect(notice).toContain("<bdi>سلمى علي</bdi>");
    expect(notice).toContain(`>${s.restore}</button>`);
    // Restoring is for those who may delete and restore.
    expect(list({ initialScan: deleted, canRestore: false })).not.toContain(`>${s.restore}</button>`);
    expect(list({ initialScan: deleted, canRestore: false })).toContain(s.deletedStudent);
  });

  it("an active or retired card opens the student; anything else filters by the text", async () => {
    lookup.mockResolvedValue({
      ok: true,
      data: { kind: "active", code: "M-000124", studentId: "s9", studentName: "x", studentCode: "M-000124", deleted: false },
    });
    expect(await resolveSearchScan("m000124", true)).toEqual({ kind: "open", studentId: "s9" });
    lookup.mockResolvedValue({
      ok: true,
      data: { kind: "retired", code: "M-000120", reason: "lost", studentId: "s9", studentName: "x", currentCode: "M-000124" },
    });
    expect(await resolveSearchScan("M-000120", true)).toEqual({
      kind: "open",
      studentId: "s9",
      retiredCode: "M-000120",
    });

    for (const data of [{ kind: "unknown" }, { kind: "otherBranch" }, { kind: "invalid" }] as const) {
      lookup.mockResolvedValue({ ok: true, data });
      expect(await resolveSearchScan(" S-000001 ", true)).toEqual({ kind: "filter", q: "S-000001" });
    }
    lookup.mockResolvedValue({ ok: false, error: { code: "unknown" } });
    expect(await resolveSearchScan("M-000001", true)).toEqual({ kind: "filter", q: "M-000001" });

    // Offline: the look-up throws; the page says so instead of crashing.
    lookup.mockReset().mockImplementationOnce(async () => {
      throw new TypeError("Failed to fetch");
    });
    expect(await resolveSearchScan("M-000001", true)).toEqual({ kind: "failed" });

    lookup.mockClear();
    // A name or a phone is never a card: no lookup, straight to the list.
    expect(await resolveSearchScan("  سلمى ", true)).toEqual({ kind: "filter", q: "سلمى" });
    expect(await resolveSearchScan("01012345678", true)).toEqual({ kind: "filter", q: "01012345678" });
    // "All branches": a card can't be read against one branch, so the code searches the list.
    expect(await resolveSearchScan("M-000123", false)).toEqual({ kind: "filter", q: "M-000123" });
    expect(lookup).not.toHaveBeenCalled();
    expect(await resolveSearchScan("   ", true)).toBeNull();
  });
});

describe.each(["ar", "en"] as const)("StudentsList (%s)", (locale) => {
  const t = DICTS[locale].client;
  const s = t.students;

  it("StudentsList puts the ID and names in <bdi>", () => {
    const html = list({}, locale);
    expect(html).toMatch(/<bdi[^>]*class="[^"]*brand[^"]*"[^>]*>M-000123<\/bdi>/);
    expect(html).toContain("<bdi>يوسف أحمد علي</bdi>");
    expect(html).toContain(`<bdi>${locale === "en" ? "Grade 10" : "الصف الأول الثانوي"}</bdi>`);
    expect(html).toContain(`<bdi>${groupDisplayName(GROUP, locale)}</bdi>`);
    expect(html).toMatch(/<bdi[^>]*>01012345678<\/bdi>/);
    expect(html).toContain(`href="/${locale}/admin/students/s1"`);
    // The search box is a scan field, and «طالب جديد» is there for those who may add.
    expect(html).toContain(`aria-label="${t.scan.camera}"`);
    expect(html).toContain(`>${s.add}</button>`);
    expect(list({ canAdd: false }, locale)).not.toContain(`>${s.add}</button>`);
  });

  it("marks inactive and deleted students, shows the branch in all branches, and the empty states", () => {
    const html = list({ rows: [row({ status: "inactive" }), row({ id: "s2", deleted: true })], showBranch: true }, locale);
    expect(html).toContain(s.inactive);
    expect(html).toContain(s.deletedStudent);
    expect(html).toContain(`<bdi>${locale === "en" ? "Miami" : "ميامي"}</bdi>`);
    expect(list({ rows: [] }, locale)).toContain(s.empty);
    const filtered = list({ rows: [], filters: { q: "سلمى", levelId: "", groupId: "", status: "" } }, locale);
    expect(filtered).toContain(s.emptyFiltered);
    expect(filtered).toContain("<bdi>سلمى</bdi>");
    expect(filtered).toContain(`>${s.clearSearch}</a>`);
  });

  it("says the list stops at 200 only when more matched, with the number formatted for the language", () => {
    const rows = Array.from({ length: 200 }, (_, i) => row({ id: `s${i}` }));
    const line = interpolate(s.truncated, { count: formatNumber(200, locale) });
    expect(list({ rows }, locale)).not.toContain(line);
    expect(list({ rows, truncated: true }, locale)).toContain(line);
    expect(line).toContain(locale === "en" ? "Showing the first 200" : "بيظهر أول 200");
  });

  it("has level, group and status filters for one branch, and only status in all branches", () => {
    const one = list({}, locale);
    for (const name of ["level", "group", "status"]) expect(one, name).toContain(`name="${name}"`);
    expect(one).toContain(`<option value="deleted">${s.deleted}</option>`);
    const all = list({ branchChosen: false, levels: [], groups: [] }, locale);
    expect(all).not.toContain('name="level"');
    expect(all).not.toContain('name="group"');
    expect(all).toContain('name="status"');
  });
});
