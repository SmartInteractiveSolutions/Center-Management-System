import { createElement, type ComponentProps } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { BranchesManager } from "@/components/branches/BranchesManager";
import { WhatsAppConnectionForm } from "@/components/branches/WhatsAppConnectionForm";
import { I18nProvider } from "@/i18n/I18nProvider";
import ar from "@/i18n/dictionaries/ar.json";
import en from "@/i18n/dictionaries/en.json";
import type { BranchRow } from "@/server/branches/branches";
import type { WhatsAppConnectionView } from "@/server/whatsapp/connections";

// The form imports server actions (database, session); a render test needs none of them.
vi.mock("server-only", () => ({}));
vi.mock("@/app/[lang]/(admin)/admin/branches/actions", () => ({
  createBranchAction: vi.fn(),
  updateBranchAction: vi.fn(),
  setBranchActiveAction: vi.fn(),
  deleteBranchAction: vi.fn(),
  restoreBranchAction: vi.fn(),
  branchCountsAction: vi.fn(),
  saveWhatsAppConnectionAction: vi.fn(),
  deleteWhatsAppConnectionAction: vi.fn(),
  testWhatsAppConnectionAction: vi.fn(),
}));

const CENTER = "11111111-1111-4111-8111-111111111111";
const connection: WhatsAppConnectionView = {
  instanceId: "9f1c2b3a-4d5e-4f60-8a7b-1c2d3e4f5a6b",
  perMinute: 25,
  hasToken: true,
};

const render = (locale: "ar" | "en", conn: WhatsAppConnectionView | null) =>
  renderToStaticMarkup(
    createElement(
      I18nProvider,
      { locale, t: (locale === "ar" ? ar : en).client } as ComponentProps<typeof I18nProvider>,
      createElement(WhatsAppConnectionForm, { centerId: CENTER, connection: conn }),
    ),
  );

/** The `<input>` tag with this `name`. */
const input = (html: string, name: string) => html.match(new RegExp(`<input[^>]*name="${name}"[^>]*>`))?.[0] ?? "";

describe("WhatsApp connection form", () => {
  it("never pre-fills the token, and says «متوصّل» with the keep-it placeholder when one is saved", () => {
    const w = ar.client.branches.whatsapp;
    const html = render("ar", { ...connection, token: "fake-token-in-view" } as WhatsAppConnectionView);
    expect(html).not.toContain("fake-token-in-view");
    const token = input(html, "token");
    expect(token).toContain('type="password"');
    expect(token).toContain('value=""');
    expect(token).toContain(`placeholder="${w.tokenKeep}"`);
    expect(token).toContain('autoComplete="new-password"');
    expect(token).not.toContain(' required=""');
    expect(html).toContain(w.connected);
    expect(html).not.toContain(w.notConnected);
    expect(input(html, "instanceId")).toContain(`value="${connection.instanceId}"`);
    expect(input(html, "perMinute")).toContain('value="25"');
    expect(html).toContain(w.test);
    expect(html).toContain(w.disconnect);
    expect(html).toContain(w.save);
  });

  it("with no connection: «مش متوصّل», the token is required, pace defaults to 10, no test or disconnect", () => {
    const w = en.client.branches.whatsapp;
    const html = render("en", null);
    const token = input(html, "token");
    expect(token).toContain('value=""');
    expect(token).toContain(' required=""');
    expect(token).not.toContain(' placeholder="');
    expect(html).toContain(w.notConnected);
    expect(input(html, "instanceId")).toContain('value=""');
    expect(input(html, "perMinute")).toContain('value="10"');
    expect(html).toContain(w.perMinuteHint);
    expect(html).not.toContain(w.test);
    expect(html).not.toContain(w.disconnect);
    expect(render("ar", null)).toContain(ar.client.branches.whatsapp.notConnected);
  });

  it("the branches list has a «واتساب» section per branch", () => {
    const branch = (id: string, name: string): BranchRow => ({
      id,
      name,
      nameEn: null,
      code: name,
      codePrefix: "M",
      address: null,
      addressEn: null,
      mapUrl: null,
      phones: null,
      active: true,
    });
    const other = "22222222-2222-4222-8222-222222222222";
    // Even a view that wrongly carried the token must not render it.
    const leaky = { ...connection, token: "fake-token-should-not-render" } as WhatsAppConnectionView;
    const html = renderToStaticMarkup(
      createElement(
        I18nProvider,
        { locale: "ar", t: ar.client } as ComponentProps<typeof I18nProvider>,
        createElement(BranchesManager, {
          branches: [branch(CENTER, "miami"), branch(other, "seouf")],
          deleted: [],
          whatsapp: { [CENTER]: leaky, [other]: null },
        }),
      ),
    );
    expect(html.match(/<details/g)).toHaveLength(2);
    expect(html.match(new RegExp(ar.client.branches.whatsapp.title, "g"))?.length).toBeGreaterThanOrEqual(2);
    expect(html).toContain(ar.client.branches.whatsapp.connected);
    expect(html).toContain(ar.client.branches.whatsapp.notConnected);
    expect(html).not.toContain("fake-token-should-not-render");
    expect(html).toContain(`value="${connection.instanceId}"`);
  });
});
