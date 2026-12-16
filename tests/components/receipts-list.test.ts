import { createElement, type ComponentProps } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ReceiptsList } from "@/components/payments/ReceiptsList";
import ar from "@/i18n/dictionaries/ar.json";
import { I18nProvider } from "@/i18n/I18nProvider";
import type { ReceiptListRow } from "@/server/payments/receipts";

const l = ar.client.payments.list;
const PAYMENT = "44444444-4444-4444-8444-444444444444";

const row = (over: Partial<ReceiptListRow> = {}): ReceiptListRow => ({
  paymentId: PAYMENT,
  receiptNo: 123,
  receivedAt: "2026-12-14T14:05:00.000Z",
  studentName: "سلمى أحمد",
  studentCode: "M-000123",
  amount: 6000,
  receivedBy: "أسماء",
  voided: false,
  branchName: "فرع ميامي",
  branchNameEn: null,
  ...over,
});

const render = (props: Partial<ComponentProps<typeof ReceiptsList>> = {}) =>
  renderToStaticMarkup(
    createElement(
      I18nProvider,
      { locale: "ar", t: ar.client } as ComponentProps<typeof I18nProvider>,
      createElement(ReceiptsList, {
        rows: [row()],
        total: 6000,
        limit: 500,
        filters: { from: "2026-12-14", to: "2026-12-14", q: "" },
        showBranch: false,
        ...props,
      }),
    ),
  );

describe("ReceiptsList", () => {
  it("links each receipt to its slip and shows the total", () => {
    const html = render();
    expect(html).toContain(`href="/ar/receipt/${PAYMENT}"`);
    expect(html).toContain("60 ج.م");
    expect(html).toContain("4:05 م");
    expect(html).toContain('value="2026-12-14"');
    expect(html).not.toContain(`>${l.voided}</span>`);
  });

  it("marks a cancelled receipt, and shows the branch only when asked", () => {
    expect(render({ rows: [row({ voided: true })] })).toContain(`>${l.voided}</span>`);
    expect(render()).not.toContain("فرع ميامي");
    expect(render({ showBranch: true })).toContain("فرع ميامي");
  });

  it("says when there is nothing, and when the list is cut", () => {
    expect(render({ rows: [], total: 0 })).toContain(l.empty);
    expect(render({ limit: 1 })).toContain(l.capped.replace("{max}", "1"));
  });
});
