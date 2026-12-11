import { createElement, type ComponentProps } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { CardBatchesManager } from "@/components/cards/CardBatchesManager";
import { PrintSingleCardButton } from "@/components/cards/PrintFilesButton";
import { batchCreatedText } from "@/components/cards/NewBatchDialog";
import { I18nProvider } from "@/i18n/I18nProvider";
import ar from "@/i18n/dictionaries/ar.json";
import en from "@/i18n/dictionaries/en.json";
import { interpolate } from "@/i18n/interpolate";
import type { CardBatchRow, CardSummary } from "@/server/students/cards";

// The manager imports a server action (database, session); a render test needs none of it.
vi.mock("server-only", () => ({}));
vi.mock("@/app/[lang]/(admin)/admin/cards/actions", () => ({
  createCardBatchAction: vi.fn(),
  getBatchPrintDataAction: vi.fn(),
  lookupCardAction: vi.fn(),
}));

const DICTS = { ar, en } as const;

const batch = (over: Partial<CardBatchRow> = {}): CardBatchRow => ({
  id: "b1",
  centerId: "c1",
  centerName: "ميامي",
  centerNameEn: "Miami",
  firstCode: "M-005001",
  lastCode: "M-010000",
  count: 5000,
  note: "March order",
  createdAt: new Date("2026-12-01T10:00:00Z"),
  createdByName: "Mona",
  blank: 4990,
  active: 8,
  retired: 2,
  ...over,
});

const summary: CardSummary = { blank: 12345, active: 70, retired: 3 };

const render = (
  props: { batches?: CardBatchRow[]; summary?: CardSummary; canCreate: boolean },
  locale: keyof typeof DICTS = "en",
) =>
  renderToStaticMarkup(
    createElement(
      I18nProvider,
      { locale, t: DICTS[locale].client } as ComponentProps<typeof I18nProvider>,
      createElement(CardBatchesManager, { batches: [batch()], summary, ...props }),
    ),
  );
const hasButton = (html: string, text: string) => html.includes(`>${text}</button>`);

describe("CardBatchesManager", () => {
  it("renders counts with interpolated numbers and hides «دفعة جديدة» without a write branch", () => {
    const s = en.client.cards;
    const html = render({ canCreate: true });
    expect(html).toContain(interpolate(s.summaryBlank, { count: "12,345" }));
    expect(html).toContain(interpolate(s.summaryActive, { count: "70" }));
    expect(html).toContain(interpolate(s.summaryRetired, { count: "3" }));
    expect(html).toContain(interpolate(s.cardsCount, { count: "5,000" }));
    expect(html).toContain(interpolate(s.counts, { blank: "4,990", active: "8", retired: "2" }));
    expect(html).not.toMatch(/\{\w+\}/);
    expect(hasButton(html, s.add)).toBe(true);
    expect(html).not.toContain(s.chooseBranch);

    const readOnly = render({ canCreate: false });
    expect(hasButton(readOnly, s.add)).toBe(false);
    expect(readOnly).toContain(s.chooseBranch);
    // Read-only still lists the batches, with their branch, and the download button.
    expect(readOnly).toContain(">Branch: <bdi>Miami</bdi></p>");
    expect(hasButton(readOnly, s.download)).toBe(true);

    const arHtml = render({ canCreate: false }, "ar");
    // The chooseBranch line names «دفعة جديدة» in its text, but there is no such button.
    expect(hasButton(arHtml, ar.client.cards.add)).toBe(false);
    expect(hasButton(render({ canCreate: true }, "ar"), ar.client.cards.add)).toBe(true);
    expect(arHtml).toContain(ar.client.cards.chooseBranch);
    expect(arHtml).toContain(interpolate(ar.client.cards.summaryBlank, { count: "12,345" }));
  });

  it("puts the codes, the note and the creator inside <bdi>", () => {
    const html = render({ canCreate: true });
    expect(html).toContain("<bdi>M-005001</bdi>");
    expect(html).toContain("<bdi>M-010000</bdi>");
    expect(html).toContain("<bdi>March order</bdi>");
    expect(html).toContain("<bdi>Mona</bdi>");
    // The branch shows only with "All branches".
    expect(html).not.toContain("<bdi>Miami</bdi>");
  });

  it("each batch has a download button, and a batch with no creator says only the date", () => {
    const s = en.client.cards;
    const html = render({ canCreate: true, batches: [batch(), batch({ id: "b2", createdByName: null, note: null })] });
    expect(html.split(`${s.download}</button>`)).toHaveLength(3);
    expect(html).toContain(`>${interpolate(s.createdOn, { date: "1 Dec 2026" })}</p>`);
  });

  it("the download button's name and the success toast isolate the codes (U+2068…U+2069)", () => {
    const html = render({ canCreate: true });
    expect(html).toContain('aria-label="Download the print files for \u2068M-005001\u2069 to \u2068M-010000\u2069"');
    expect(batchCreatedText(en.client.cards.created, { firstCode: "M-005001", lastCode: "M-010000" })).toBe(
      "Batch created: \u2068M-005001\u2069 to \u2068M-010000\u2069",
    );
    expect(batchCreatedText(ar.client.cards.created, { firstCode: "M-000001", lastCode: "M-000002" })).toContain(
      "\u2068M-000001\u2069",
    );
  });

  it("an empty list says so", () => {
    expect(render({ canCreate: true, batches: [] })).toContain(en.client.cards.empty);
  });

  it("each batch also has a proof button, named with its isolated range, in both languages", () => {
    const html = render({ canCreate: false });
    expect(hasButton(html, en.client.cards.proof)).toBe(true);
    expect(html).toContain('aria-label="Download a proof of the cards \u2068M-005001\u2069 to \u2068M-010000\u2069"');
    expect(hasButton(render({ canCreate: true }, "ar"), ar.client.cards.proof)).toBe(true);
    // Nothing has been built, so no missing-phone or missing-address note and no file list.
    expect(html).not.toContain(en.client.cards.branchPhoneMissing);
    expect(html).not.toContain(en.client.cards.branchAddressMissing);
    expect(html).not.toContain('role="alert"');
    expect(html).not.toContain('role="region"');
  });
});

describe("PrintSingleCardButton", () => {
  it("names the card it reprints, the code isolated", () => {
    const html = renderToStaticMarkup(
      createElement(
        I18nProvider,
        { locale: "en", t: en.client } as ComponentProps<typeof I18nProvider>,
        createElement(PrintSingleCardButton, {
          code: "M-000123",
          branchName: "ميامي",
          branchPhone: null,
          branchPhones: [],
          branchAddress: null,
          loginUrl: "https://saqr.example/ar/login",
          linksUrl: "https://saqr.example/ar/links",
        }),
      ),
    );
    expect(hasButton(html, en.client.cards.printCard)).toBe(true);
    expect(html).toContain('aria-label="Print card \u2068M-000123\u2069"');
  });

  it("with load, needs no card data up front; without a code its label is the plain one", () => {
    const load = vi.fn();
    const html = renderToStaticMarkup(
      createElement(
        I18nProvider,
        { locale: "en", t: en.client } as ComponentProps<typeof I18nProvider>,
        createElement(PrintSingleCardButton, { load }),
      ),
    );
    expect(hasButton(html, en.client.cards.printCard)).toBe(true);
    expect(html).toContain(`aria-label="${en.client.cards.printCard}"`);
    expect(load).not.toHaveBeenCalled();
  });
});
