import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import ar from "@/i18n/dictionaries/ar.json";
import en from "@/i18n/dictionaries/en.json";
import { chargeLabelText } from "@/components/payments/labels";
import { ReceiptSlip } from "@/components/payments/ReceiptSlip";
import type { ReceiptView } from "@/server/payments/receipts";

// The 80 mm slip (spec 2026-12-14-payments-design §5.6), rendered as the print page renders it.

const GROUP = "تالتة ثانوي – رياضيات – 4:00 م – السبت – أ. أحمد سمير";
const t = ar.client.payments.receipt;

const receipt = (over: Partial<ReceiptView> = {}): ReceiptView => ({
  paymentId: "44444444-4444-4444-8444-444444444444",
  receiptNo: 123,
  branchName: "فرع ميامي",
  branchNameEn: "Miami",
  branchPhones: ["01001234567", "034567890"],
  // 2026-12-14 16:05 in Cairo.
  receivedAt: "2026-12-14T14:05:00.000Z",
  student: { name: "سلمى أحمد", code: "M-000123" },
  lines: [{ label: { period: "2026-12", groupName: GROUP, title: null }, amount: 6000 }],
  toCredit: 0,
  amount: 6000,
  owesAfter: 2000,
  creditAfter: 0,
  receivedBy: "أسماء",
  note: null,
  voided: null,
  ...over,
});

const render = (r: ReceiptView, locale: "ar" | "en" = "ar") =>
  renderToStaticMarkup(
    createElement(ReceiptSlip, {
      receipt: r,
      locale,
      t: (locale === "ar" ? ar : en).client.payments.receipt,
      centreName: (locale === "ar" ? ar : en).meta.siteName,
    }),
  ).replace(/&amp;/g, "&");

const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");

describe("chargeLabelText", () => {
  it("names a monthly fee by its month and group, a one-off by its title", () => {
    expect(chargeLabelText({ period: "2026-12", groupName: GROUP, title: null }, "ar")).toBe(`ديسمبر 2026 · ${GROUP}`);
    expect(chargeLabelText({ period: "2026-12", groupName: "Maths", title: null }, "en")).toBe("December 2026 · Maths");
    expect(chargeLabelText({ period: "2027-01", groupName: null, title: null }, "ar")).toBe("يناير 2027");
    expect(chargeLabelText({ period: null, groupName: null, title: "كتاب الترم" }, "ar")).toBe("كتاب الترم");
  });
});

describe("ReceiptSlip", () => {
  it("prints the centre, branch, phones, number, date and time, student, lines, total and what's left", () => {
    const html = render(receipt());
    const s = text(html);
    expect(html).toMatch(/dir="rtl"/);
    expect(s).toContain(ar.meta.siteName);
    expect(s).toContain("فرع ميامي");
    expect(s).toContain("01001234567");
    expect(s).toContain("034567890");
    expect(s).toContain("إيصال رقم 123");
    expect(s).toContain("14 ديسمبر 2026");
    expect(s).toContain("4:05 م");
    expect(s).toContain("سلمى أحمد");
    expect(s).toContain("M-000123");
    expect(s).toContain(`ديسمبر 2026 · ${GROUP}`);
    expect(s).toContain("60 ج.م");
    expect(s).toContain(t.total);
    expect(s).toContain(t.owesAfter);
    expect(s).toContain("20 ج.م");
    expect(s).toContain(t.creditAfter);
    expect(s).toContain("أسماء");
    expect(s).not.toContain(t.voided);
  });

  it("has the «رصيد» line only when money went to credit", () => {
    expect(render(receipt())).not.toContain(`>${t.credit}<`);
    const html = render(receipt({ amount: 10_000, toCredit: 4000, creditAfter: 4000 }));
    expect(html).toContain(`>${t.credit}<`);
    expect(text(html)).toContain("40 ج.م");
  });

  it("prints the note when there is one", () => {
    expect(text(render(receipt({ note: "دفع أبوها" })))).toContain("دفع أبوها");
  });

  it("a cancelled receipt says «ملغي» across it, with the reason and who cancelled", () => {
    const html = render(
      receipt({ voided: { at: "2026-12-14T15:00:00.000Z", by: "منى", reason: "اتكتب غلط" } }),
    );
    const s = text(html);
    expect(html).toContain(`>${t.voided}<`);
    expect(s).toContain("اتكتب غلط");
    expect(s).toContain("منى");
  });

  it("is black on white, 72 mm wide", () => {
    const html = render(receipt());
    expect(html).toContain("w-[72mm]");
    expect(html).toContain("bg-white");
    expect(html).toContain("text-black");
  });

  it("reads left to right in English with the English branch name", () => {
    const html = render(receipt(), "en");
    expect(html).toMatch(/dir="ltr"/);
    expect(text(html)).toContain("Miami");
    expect(text(html)).toContain("EGP 60");
  });
});
