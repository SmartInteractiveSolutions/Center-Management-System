import { createElement, type ComponentProps, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { AttachmentField, NewCampaignForm, SheetSummary } from "@/components/campaigns/NewCampaignForm";
import { I18nProvider } from "@/i18n/I18nProvider";
import ar from "@/i18n/dictionaries/ar.json";
import en from "@/i18n/dictionaries/en.json";
import { formatNumber } from "@/i18n/format";
import { interpolate, isolate } from "@/i18n/interpolate";
import { MAX_RECIPIENTS, buildRecipients } from "@/lib/campaigns/recipients";
import type { CampaignPhone } from "@/lib/whatsapp/phones";

// The form imports server actions (database, session); a render test needs none of them.
vi.mock("server-only", () => ({}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }) }));
vi.mock("@/app/[lang]/(admin)/admin/campaigns/actions", () => ({
  createCampaignAction: vi.fn(),
  sendTestMessageAction: vi.fn(),
  testResultAction: vi.fn(),
}));

const CENTER = "11111111-1111-4111-8111-111111111111";
const PHONE: CampaignPhone = {
  id: "p1",
  label: "Front desk",
  mobile: "201012345678",
  block: null,
  stopReason: null,
  sentToday: 0,
  perDay: 100,
  perMinute: 4,
  fromMinute: 540,
  toMinute: 1260,
};

const render = (el: ReactElement, locale: "ar" | "en" = "ar") =>
  renderToStaticMarkup(
    createElement(I18nProvider, { locale, t: (locale === "ar" ? ar : en).client } as ComponentProps<typeof I18nProvider>, el),
  );

describe("new campaign form", () => {
  it("shows how many numbers were kept and removed, with the removed rows and their reasons", () => {
    const { recipients, skipped } = buildRecipients(
      {
        headers: ["mobile", "name"],
        rows: [
          ["01012345678", "منى"],
          ["1012345678", "dup"],
          ["0223456789", "landline"],
          ["", "empty"],
          ["01112345678", "علي"],
        ],
      },
      { phone: 0, name: 1 },
    );
    const html = render(createElement(SheetSummary, { valid: recipients.length, skipped }));
    expect(html).toContain("2 رقم صالح، 3 اتشالوا");
    expect(html).toContain(ar.client.campaigns.showSkipped);
    expect(html).toContain(ar.client.campaigns.reasons.duplicate);
    expect(html).toContain(ar.client.campaigns.reasons.notMobile);
    expect(html).toContain(ar.client.campaigns.reasons.empty);
    expect(html).toContain("<bdi>0223456789</bdi>");
    expect(render(createElement(SheetSummary, { valid: 2, skipped: [] }), "en")).not.toContain("<details");
  });

  it("without Vercel Blob says to turn on Storage → Blob instead of a file picker, and text-only still saves", () => {
    const html = render(createElement(NewCampaignForm, { centerId: CENTER, phones: [PHONE], blobReady: false }));
    expect(html).toContain(ar.client.campaigns.blobMissing);
    expect(html).toContain("لازم تفعّل التخزين في Vercel (Storage → Blob) عشان ترفع صور وفيديوهات");
    expect(html).not.toContain(ar.client.campaigns.attachmentHint);
    expect(html).toContain(ar.client.campaigns.saveAndStart);
    expect(html).toContain(ar.client.campaigns.saveDraft);
    expect(html).toContain('accept=".csv,.xlsx"');
    expect(html).toContain(ar.client.campaigns.insertName);
    expect(html).toContain(ar.client.campaigns.testSend);
  });

  it("has the typed-numbers box, with its label tied to it, in both languages", () => {
    for (const [locale, dict] of [["ar", ar], ["en", en]] as const) {
      const html = render(createElement(NewCampaignForm, { centerId: CENTER, phones: [PHONE], blobReady: true }), locale);
      const label = new RegExp(`<label[^>]*for="([^"]+)"[^>]*>${dict.client.campaigns.typed}</label>`).exec(html);
      expect(label, locale).not.toBeNull();
      expect(html).toMatch(new RegExp(`<textarea[^>]*id="${label![1]}"`));
      expect(html).toContain(dict.client.campaigns.typedHint.replace("{max}", formatNumber(MAX_RECIPIENTS, locale)));
      expect(html).toContain(dict.client.campaigns.needRecipients);
    }
  });

  it("labels typed lines in the removed list with their line number", () => {
    const html = render(
      createElement(SheetSummary, {
        valid: 1,
        skipped: [
          { row: 2, value: "01312345678", reason: "notMobile" },
          { row: 2, value: "966501234567", reason: "noCountryCode", typed: true },
        ],
      }),
      "en",
    );
    expect(html).toContain(en.client.campaigns.typedLine.replace("{n}", "2"));
    expect(html).toContain(en.client.campaigns.reasons.noCountryCode);
    expect(html).toContain("<bdi>966501234567</bdi>");
  });

  it("with Blob shows the attachment picker and its limits", () => {
    const html = render(createElement(NewCampaignForm, { centerId: CENTER, phones: [PHONE], blobReady: true }), "en");
    expect(html).not.toContain(en.client.campaigns.blobMissing);
    expect(html).toContain(en.client.campaigns.attachmentHint);
    expect(html).toContain("{name}");
  });

  const att = (n: number, kind: "image" | "file" = "file") => ({
    id: `a${n}`,
    url: `https://x.public.blob.vercel-storage.com/campaigns/${n}.pdf`,
    kind,
    mimetype: "application/pdf",
    fileName: `ملف-${n}.pdf`,
  });
  const field = (attachments: ReturnType<typeof att>[], locale: "ar" | "en" = "ar") =>
    render(
      createElement(AttachmentField, {
        inputId: "a",
        blobMissing: false,
        attachments,
        progress: null,
        onPick: () => {},
        onMove: () => {},
        onRemove: () => {},
      }),
      locale,
    );

  it("lists the uploaded attachments in order, each with move up/down and remove", () => {
    const html = field([att(1), att(2), att(3)]);
    const c = ar.client.campaigns;
    expect(html.indexOf("<bdi>ملف-1.pdf</bdi>")).toBeLessThan(html.indexOf("<bdi>ملف-2.pdf</bdi>"));
    expect(html.indexOf("<bdi>ملف-2.pdf</bdi>")).toBeLessThan(html.indexOf("<bdi>ملف-3.pdf</bdi>"));
    expect(html.split(c.removeAttachment).length - 1).toBe(3);
    // The first can't go up, the last can't go down.
    // Each button names its file; the first can't go up, the last can't go down.
    const button = (label: string, n: number) =>
      (html.match(/<button[^>]*>/g) ?? []).find((b) => b.includes(`aria-label="${interpolate(label, { name: isolate(`ملف-${n}.pdf`) })}"`));
    expect([1, 2, 3].map((n) => button(c.moveUp, n)?.includes('disabled=""'))).toEqual([true, false, false]);
    expect([1, 2, 3].map((n) => button(c.moveDown, n)?.includes('disabled=""'))).toEqual([false, false, true]);
    expect([1, 2, 3].every((n) => button(c.removeNamed, n))).toBe(true);
    expect(html).toContain('type="file"');
    expect(html).toContain(c.attachmentsOrder.replace("{max}", "5"));
  });

  it("at 5 attachments there is no picker, only the note that the list is full", () => {
    const html = field([1, 2, 3, 4, 5].map((n) => att(n)), "en");
    expect(html).not.toContain('type="file"');
    expect(html).toContain(en.client.campaigns.attachmentsFull.replace("{max}", "5").replace(/'/g, "&#x27;"));
  });

  it("offers the sample file next to the upload, in both languages", () => {
    for (const [locale, dict] of [["ar", ar], ["en", en]] as const) {
      const html = render(createElement(NewCampaignForm, { centerId: CENTER, phones: [PHONE], blobReady: true }), locale);
      expect(html).toContain(`${dict.client.campaigns.template.download}</button>`);
    }
  });
});
