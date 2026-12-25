import { createElement, type ComponentProps } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { CampaignView, campaignActions, type CampaignViewData } from "@/components/campaigns/CampaignView";
import { I18nProvider } from "@/i18n/I18nProvider";
import ar from "@/i18n/dictionaries/ar.json";
import en from "@/i18n/dictionaries/en.json";
import { interpolate } from "@/i18n/interpolate";
import type { CampaignPhone } from "@/lib/whatsapp/phones";

// The view imports server actions (database, session); a render test needs none of them.
vi.mock("server-only", () => ({}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }) }));
vi.mock("@/app/[lang]/(admin)/admin/campaigns/actions", () => ({
  createCampaignAction: vi.fn(),
  sendTestMessageAction: vi.fn(),
  startCampaignAction: vi.fn(),
  pauseCampaignAction: vi.fn(),
  cancelCampaignAction: vi.fn(),
  deleteCampaignAction: vi.fn(),
  nudgeCampaignAction: vi.fn(),
  resendFailedAction: vi.fn(),
  setCampaignPhonesAction: vi.fn(),
}));

const base: CampaignViewData = {
  id: "11111111-1111-4111-8111-111111111111",
  name: "عروض الترم",
  status: "draft",
  message: "أهلاً يا جماعة",
  attachments: [],
  counts: { pending: 530, sending: 0, queued: 10, sent: 320, unconfirmed: 0, failed: 5, skipped: 0 },
  total: 865,
  createdAt: new Date("2026-12-13T10:00:00Z"),
  startedAt: null,
  finishedAt: null,
  pausedReason: null,
  failedUnclear: 0,
  unclearTooSoon: 0,
  phones: [],
  phoneIds: null,
};
const phone: CampaignPhone = {
  id: "p1",
  label: "الأول",
  mobile: "201012345678",
  block: null,
  stopReason: null,
  sentToday: 12,
  perDay: 100,
  perMinute: 4,
  fromMinute: 540,
  toMinute: 1260,
};
const ALL = { add: true, edit: true, delete: true };

const render = (over: Partial<CampaignViewData>, rights = ALL, locale: "ar" | "en" = "ar") =>
  renderToStaticMarkup(
    createElement(
      I18nProvider,
      { locale, t: (locale === "ar" ? ar : en).client } as ComponentProps<typeof I18nProvider>,
      createElement(CampaignView, { campaign: { ...base, ...over }, rights }),
    ),
  );

const button = (html: string, label: string) => new RegExp(`<button[^>]*>${label}</button>`).test(html);

describe("campaign view", () => {
  const c = ar.client.campaigns;

  it("hides Delete while WhatsApp is still sending a finished campaign's messages", () => {
    expect(button(render({ status: "done", counts: { ...base.counts, pending: 0, queued: 3 } }), c.delete)).toBe(false);
    expect(button(render({ status: "done", counts: { ...base.counts, pending: 0, queued: 0 } }), c.delete)).toBe(true);
  });

  it("hides Start without campaigns.add", () => {
    expect(button(render({ status: "draft" }), c.start)).toBe(true);
    expect(button(render({ status: "draft" }, { add: false, edit: true, delete: true }), c.start)).toBe(false);
  });

  it("shows Pause only while sending, and Resume only when paused", () => {
    expect(button(render({ status: "sending" }), c.pause)).toBe(true);
    for (const status of ["draft", "paused", "done", "cancelled"] as const) {
      expect(button(render({ status }), c.pause), status).toBe(false);
    }
    expect(button(render({ status: "paused" }), c.resume)).toBe(true);
    expect(button(render({ status: "sending" }), c.resume)).toBe(false);
    expect(button(render({ status: "sending" }, { add: true, edit: false, delete: true }), c.pause)).toBe(false);
  });

  it("offers Delete only for a draft, done or cancelled campaign, to someone with delete", () => {
    expect(campaignActions("sending", ALL).delete).toBe(false);
    expect(campaignActions("paused", ALL).delete).toBe(false);
    expect(campaignActions("done", ALL)).toEqual({
      start: false,
      resume: false,
      resend: true,
      pause: false,
      cancel: false,
      delete: true,
    });
    expect(campaignActions("draft", { add: true, edit: true, delete: false }).delete).toBe(false);
    expect(campaignActions("draft", ALL).cancel).toBe(true);
    expect(button(render({ status: "done", counts: { ...base.counts, queued: 0 } }), c.delete)).toBe(true);
  });

  it("shows the counts, the progress, the name and message in <bdi>, and the refresh note while sending", () => {
    const html = render({ status: "sending" });
    expect(html).toContain("اتبعت 320 من 865");
    expect(html).toContain('role="progressbar"');
    expect(html).toContain('aria-valuenow="38"');
    expect(html).toContain("<bdi>عروض الترم</bdi>");
    expect(html).toMatch(/<bdi[^>]*>أهلاً يا جماعة<\/bdi>/);
    for (const s of Object.values(c.recipientStatus)) expect(html).toContain(s);
    expect(html).toContain(c.autoRefresh);
    expect(render({ status: "paused", counts: { ...base.counts, queued: 0 } })).not.toContain(c.autoRefresh);
  });

  it("shows the old service's status only when a number still has it", () => {
    expect(render({ counts: { ...base.counts, queued: 0 } })).not.toContain(c.recipientStatus.queued);
    expect(render({ counts: { ...base.counts, queued: 2 } })).toContain(c.recipientStatus.queued);
  });

  it("says why a campaign paused itself, in both languages; nothing for a pause by hand", () => {
    const reasons = ["whatsappAuth", "notConnected", "branchDeleted", "repeatedRefusals", "fileFailed"] as const;
    expect(Object.keys(c.pauseReasons).sort()).toEqual([...reasons].sort());
    expect(Object.keys(en.client.campaigns.pauseReasons).sort()).toEqual([...reasons].sort());
    for (const reason of reasons) {
      expect(render({ status: "paused", pausedReason: reason })).toContain(c.pauseReasons[reason]);
      expect(render({ status: "paused", pausedReason: reason }, ALL, "en")).toContain(
        en.client.campaigns.pauseReasons[reason].replace(/'/g, "&#x27;"),
      );
    }
    const manual = render({ status: "paused", pausedReason: null });
    for (const text of Object.values(c.pauseReasons)) expect(manual).not.toContain(text);
    // Only while paused: a reason left on a cancelled campaign isn't shown.
    expect(render({ status: "cancelled", pausedReason: "branchDeleted" })).not.toContain(c.pauseReasons.branchDeleted);
  });

  it("offers to send again to failed numbers, while sending, paused or done, to someone with edit", () => {
    for (const status of ["sending", "paused", "done"] as const) expect(render({ status }), status).toContain(c.resend);
    for (const status of ["draft", "cancelled"] as const) expect(render({ status }), status).not.toContain(c.resend);
    expect(render({ status: "done" }, { add: true, edit: false, delete: true })).not.toContain(c.resend);
    expect(render({ status: "done", counts: { ...base.counts, failed: 0 } })).not.toContain(c.resend);
  });

  it("refreshes itself while a number is still being sent, also after a cancel", () => {
    const counts = { ...base.counts, pending: 0, sending: 1, queued: 0 };
    for (const status of ["sending", "cancelled"] as const) expect(render({ status, counts }), status).toContain(c.autoRefresh);
    expect(render({ status: "done", counts: { ...counts, sending: 0 } })).not.toContain(c.autoRefresh);
  });

  it("shows the phones it is sent from, and why nothing goes out when each is held back", () => {
    const p = ar.client.phonePicker;
    const phones = [phone, { ...phone, id: "p2", label: "التاني", block: "hours" as const }];
    const all = render({ status: "sending", phones });
    expect(all).toContain("<bdi class=\"font-medium\">الأول</bdi>");
    expect(all).toContain("التاني");
    expect(all).toContain(interpolate(p.today, { sent: "12", max: "100" }));
    expect(all).not.toContain(p.waiting);
    const one = render({ status: "sending", phones, phoneIds: ["p2"] });
    expect(one).not.toContain("الأول");
    expect(one).toContain(p.waiting);
    expect(render({ status: "sending" })).toContain(p.none);
    expect(render({ status: "done", phones })).not.toContain(p.sectionTitle);
    expect(button(all, p.edit)).toBe(true);
    expect(button(render({ status: "sending", phones }, { add: true, edit: false, delete: true }), p.edit)).toBe(false);
  });

  it("asks apart about the numbers that may have got it, and explains what unconfirmed means", () => {
    const refusedOnly = render({ status: "done" });
    expect(button(refusedOnly, c.resend)).toBe(true);
    expect(button(refusedOnly, c.resendUnclear)).toBe(false);
    expect(refusedOnly).not.toContain(c.unconfirmedNote);

    const unclearOnly = render({ status: "done", counts: { ...base.counts, failed: 0, unconfirmed: 5 }, failedUnclear: 5 });
    expect(button(unclearOnly, c.resend)).toBe(false);
    expect(button(unclearOnly, c.resendUnclear)).toBe(true);
    expect(unclearOnly).toContain(c.unconfirmedNote);

    const both = render({ status: "done", counts: { ...base.counts, unconfirmed: 3 }, failedUnclear: 3 });
    expect(button(both, c.resend)).toBe(true);
    expect(button(both, c.resendUnclear)).toBe(true);
    // Counted as dealt with, like the failed ones.
    expect(both).toContain('aria-valuenow="38"');
  });

  it("says when the numbers with no result can be sent to again, and offers only those that can", () => {
    const counts = { ...base.counts, failed: 0, unconfirmed: 5 };
    const allTooSoon = render({ status: "done", counts, failedUnclear: 5, unclearTooSoon: 5 });
    expect(button(allTooSoon, c.resendUnclear)).toBe(false);
    expect(allTooSoon).toContain(c.resendTooSoon);
    const some = render({ status: "done", counts, failedUnclear: 5, unclearTooSoon: 2 });
    expect(button(some, c.resendUnclear)).toBe(true);
    expect(some).toContain(c.resendTooSoon);
    expect(render({ status: "done", counts, failedUnclear: 5 })).not.toContain(c.resendTooSoon);
  });

  it("once the files are deleted, says why the failed numbers can't be sent again", () => {
    const attachments = [{ url: "", kind: "image" as const, mimetype: "image/jpeg", fileName: "offer.jpg" }];
    const html = render({ status: "done", attachments });
    expect(html).not.toContain(c.resend);
    expect(html).toContain(c.resendFilesGone);
    expect(render({ status: "done", attachments, counts: { ...base.counts, failed: 0 } })).not.toContain(c.resendFilesGone);
  });

  it("names a file deleted after the campaign finished, without a link", () => {
    const html = render({
      status: "done",
      attachments: [{ url: "", kind: "image", mimetype: "image/jpeg", fileName: "offer.jpg" }],
    });
    expect(html).toContain("offer.jpg");
    expect(html).toContain("اتمسح بعد ما الحملة خلصت");
    expect(html).not.toContain('target="_blank"');
  });

  it("lists the attachments in order, each with its kind and a link", () => {
    const url = (n: string) => `https://abc.public.blob.vercel-storage.com/campaigns/${n}`;
    const html = render(
      {
        attachments: [
          { url: url("flyer.png"), kind: "image", mimetype: "image/png", fileName: "flyer.png" },
          { url: url("t.pdf"), kind: "file", mimetype: "application/pdf", fileName: "جدول.pdf" },
        ],
      },
      ALL,
      "en",
    );
    const k = en.client.campaigns.kinds;
    expect(html.indexOf("<bdi>flyer.png</bdi>")).toBeLessThan(html.indexOf("<bdi>جدول.pdf</bdi>"));
    expect(html).toContain(`href="${url("flyer.png")}"`);
    expect(html).toContain(`href="${url("t.pdf")}"`);
    expect(html).toContain(k.image);
    expect(html).toContain(k.file);
    expect(render({}, ALL, "en")).not.toContain(en.client.campaigns.attachmentTitle);
  });
});
