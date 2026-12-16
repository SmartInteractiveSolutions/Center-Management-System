import { createElement, type ComponentProps } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { TermCleanupPanel, type TermCleanupBranch } from "@/components/students/TermCleanupPanel";
import { I18nProvider } from "@/i18n/I18nProvider";
import ar from "@/i18n/dictionaries/ar.json";
import en from "@/i18n/dictionaries/en.json";
import type { TermCleanupRow } from "@/server/students/term-cleanup";

// The panel imports its server actions (database, session); a render test needs none of it.
vi.mock("server-only", () => ({}));
vi.mock("@/app/[lang]/(admin)/admin/new-term/actions", () => ({
  startTermCleanupAction: vi.fn(),
  undoTermCleanupAction: vi.fn(),
}));

const DICTS = { ar, en } as const;

const counts = {
  students: 120,
  parents: 95,
  enrollments: 210,
  cards: 118,
  studentLogins: 30,
  parentLogins: 12,
  owing: 7,
  owingTotal: 125050,
};

const cleanup = (over: Partial<TermCleanupRow> = {}): TermCleanupRow => ({
  id: "c1",
  status: "pending",
  counts,
  createdAt: new Date("2026-12-10T10:00:00Z"),
  createdByName: "منى المديرة",
  purgeAfter: new Date("2026-12-17T10:00:00Z"),
  undoneAt: null,
  undoneByName: null,
  erasedAt: null,
  daysLeft: 5,
  ...over,
});

const branch = (over: Partial<TermCleanupBranch> = {}): TermCleanupBranch => ({
  id: "6f1c2f0e-8c7b-4b0e-9a55-1d2b3c4d5e6f",
  name: "ميامي",
  nameEn: "Miami",
  counts,
  pending: null,
  history: [],
  ...over,
});

function render(locale: "ar" | "en", b: TermCleanupBranch | null) {
  return renderToStaticMarkup(
    createElement(
      I18nProvider,
      { locale, t: DICTS[locale].client } as ComponentProps<typeof I18nProvider>,
      createElement(TermCleanupPanel, { branch: b }),
    ),
  );
}

describe("TermCleanupPanel", () => {
  it("asks for a branch with All branches chosen, and offers nothing else", () => {
    const html = render("ar", null);
    expect(html).toContain(ar.client.newTerm.chooseBranch);
    expect(html).not.toContain(ar.client.newTerm.exportFirst);
    expect(html).not.toContain(ar.client.newTerm.start);
    expect(html).not.toContain("<form");
  });

  it("shows the export first, the counts, and the red start button disabled until the name is typed", () => {
    const html = render("ar", branch());
    const t = ar.client.newTerm;
    expect(html).toContain(t.exportFirst);
    expect(html).toContain('href="/api/students/export?center=6f1c2f0e-8c7b-4b0e-9a55-1d2b3c4d5e6f"');
    expect(html.indexOf(t.exportFirst)).toBeLessThan(html.indexOf(t.start));
    for (const k of Object.keys(counts) as (keyof typeof counts)[]) expect(html).toContain(t.counts[k]);
    expect(html).toContain('<span class="font-bold tabular-nums">120</span>');
    // How many students owe, and the total as money.
    expect(html).toContain('<span class="font-bold tabular-nums">7</span>');
    expect(html).toContain("<bdi>1,250.50 ج.م</bdi>");
    // The destructive button, in red and disabled.
    const button = /<button[^>]*type="submit"[^>]*>[\s\S]*?<\/button>/.exec(html)![0];
    expect(button).toContain(t.start);
    expect(button).toMatch(/\sdisabled=""/);
    expect(button).toContain("bg-destructive");
    expect(html).toContain('name="confirmName"');
    // The branch's name sits in <bdi>, in the label and the heading line.
    expect(html).toContain("<bdi>ميامي</bdi>");
    expect(html).not.toContain("lucide-undo");
  });

  it("shows the English name in English, in <bdi>", () => {
    const html = render("en", branch());
    expect(html).toContain("<bdi>Miami</bdi>");
    expect(html).toContain("Type the branch&#x27;s name to confirm: <bdi>Miami</bdi>");
  });

  it("shows a pending clean-up with its days left and «تراجع», and hides the start form", () => {
    const html = render("ar", branch({ pending: cleanup() }));
    const t = ar.client.newTerm;
    expect(html).toContain(t.pendingTitle);
    expect(html).toContain(t.daysLeft.replace("{count}", "5"));
    // The «تراجع» button.
    expect(html).toMatch(new RegExp(`<button[^>]*>(?:(?!</button>).)*lucide-undo(?:(?!</button>).)*${t.undo}</button>`));
    expect(html).toContain("<bdi>منى المديرة</bdi>");
    expect(html).not.toContain(t.start);
    expect(html).not.toContain('name="confirmName"');
  });

  it("a pending clean-up shows what was owed, also when nobody owed; one that never counted it shows neither line", () => {
    const c = ar.client.newTerm.counts;
    const none = render("ar", branch({ pending: cleanup({ counts: { ...counts, owing: 0, owingTotal: 0 } }) }));
    expect(none).toContain(c.owing);
    expect(none).toContain("<bdi>0 ج.م</bdi>");
    const before = render("ar", branch({ pending: cleanup({ counts: { ...counts, owing: null, owingTotal: null } }) }));
    expect(before).toContain(c.parentLogins);
    expect(before).not.toContain(c.owing);
    expect(before).not.toContain(c.owingTotal);
  });

  it("past clean-ups: undone, waiting to be erased (no undo) and erased, each with its own line", () => {
    const history = [
      cleanup({ id: "w", status: "waiting", daysLeft: 0 }),
      cleanup({ id: "e", status: "erased", erasedAt: new Date("2026-11-20T02:00:00Z"), daysLeft: 0 }),
      cleanup({ id: "u", status: "undone", undoneAt: new Date("2026-11-02T10:00:00Z"), undoneByName: "منى", daysLeft: 0 }),
    ];
    const html = render("en", branch({ history }));
    const t = en.client.newTerm;
    expect(html).toContain(t.historyTitle);
    expect(html).toContain(t.statusWaiting.split("{date}")[0]);
    expect(html).toContain(t.statusErased.split("{date}")[0]);
    expect(html).toContain(t.statusUndone.split("{date}")[0]);
    // No «تراجع» anywhere in the history, the waiting one included.
    expect(html).not.toContain("lucide-undo");
    expect(html).toContain("<bdi>منى المديرة</bdi>");
  });
});
